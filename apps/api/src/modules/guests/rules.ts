/**
 * Seating rules that name a household, after a split or a merge. The caller holds lockPlans;
 * every changed plan moves its revision once, so open editors pick the rules up.
 */
import type { MergePreviewDto } from '@wp/core/contracts/guests';
import type { DbClient, Prisma } from '@wp/db';

type Tx = Prisma.TransactionClient;

const naming = (client: DbClient, weddingId: string, householdId: string) =>
  client.seatingRule.findMany({
    where: { weddingId, deletedAt: null, members: { some: { householdId } } },
    include: { members: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

type Rule = Awaited<ReturnType<typeof naming>>[number];

/** A rule between the two households alone has nothing left to say once they are one. */
const survivesMerge = (rule: Rule, targetId: string, sourceId: string) =>
  rule.members.some((m) => m.householdId === targetId)
    ? rule.members.filter((m) => m.householdId !== sourceId).length >= 2
    : true;

export async function planRuleRewrite(
  client: DbClient,
  weddingId: string,
  sourceId: string,
  targetId: string,
): Promise<MergePreviewDto['rules']> {
  const rules = await naming(client, weddingId, sourceId);
  return rules.map((rule) => ({
    ruleId: rule.id,
    eventId: rule.eventId,
    type: rule.type,
    outcome: survivesMerge(rule, targetId, sourceId) ? 'rewritten' : 'removed',
  }));
}

function revisions(tx: Tx) {
  const bumped = new Map<string, number>();
  return async (eventId: string): Promise<number> => {
    let revision = bumped.get(eventId);
    if (revision === undefined) {
      const plan = await tx.floorPlan.findUnique({ where: { eventId } });
      revision = plan ? plan.revision + 1 : 0;
      if (plan) await tx.floorPlan.update({ where: { eventId }, data: { revision } });
      bumped.set(eventId, revision);
    }
    return revision;
  };
}

export async function rewriteRulesForMerge(
  tx: Tx,
  weddingId: string,
  sourceId: string,
  targetId: string,
): Promise<void> {
  const revisionOf = revisions(tx);
  for (const rule of await naming(tx, weddingId, sourceId)) {
    const revision = await revisionOf(rule.eventId);
    if (!survivesMerge(rule, targetId, sourceId)) {
      await tx.seatingRule.update({
        where: { id: rule.id },
        data: { deletedAt: new Date(), revision },
      });
      continue;
    }
    const member = { ruleId: rule.id, householdId: sourceId };
    if (rule.members.some((m) => m.householdId === targetId)) {
      await tx.seatingRuleMember.deleteMany({ where: member });
    } else {
      await tx.seatingRuleMember.updateMany({ where: member, data: { householdId: targetId } });
    }
    await tx.seatingRule.update({ where: { id: rule.id }, data: { revision } });
  }
}

/**
 * Both parts stay bound by the family's rules. "Together" takes the new household as one more
 * member. "Apart" separates its members from each other, so the new household gets a copy of the
 * rule instead: as a member it would be kept apart from the family it left.
 */
export async function rewriteRulesForSplit(
  tx: Tx,
  weddingId: string,
  split: { from: string; to: string; movedGuestIds: readonly string[] },
): Promise<void> {
  const revisionOf = revisions(tx);
  for (const rule of await naming(tx, weddingId, split.from)) {
    const named = new Set(rule.members.flatMap((m) => (m.guestId ? [m.guestId] : [])));
    // Everybody who left is named on their own: the rule already covers them.
    if (split.movedGuestIds.every((id) => named.has(id))) continue;
    const revision = await revisionOf(rule.eventId);
    if (rule.type === 'together') {
      await tx.seatingRuleMember.create({ data: { ruleId: rule.id, householdId: split.to } });
      await tx.seatingRule.update({ where: { id: rule.id }, data: { revision } });
      continue;
    }
    await tx.seatingRule.create({
      data: {
        weddingId,
        eventId: rule.eventId,
        type: rule.type,
        revision,
        members: {
          create: rule.members.map((m) =>
            m.guestId
              ? { guestId: m.guestId }
              : { householdId: m.householdId === split.from ? split.to : m.householdId! },
          ),
        },
      },
    });
  }
}
