/**
 * Splitting and merging families after links went out. Answers and dietary notes belong to the
 * guest and travel with them; what belongs to the household is decided here.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type {
  HouseholdDto,
  MergePreviewDto,
  mergeHouseholdsSchema,
  splitHouseholdSchema,
  SplitResultDto,
} from '@wp/core/contracts/guests';
import { AppError } from '@wp/core/errors';
import { MAX_PLUS_ONES } from '@wp/core/guests/import-types';
import { defaultHouseholdName } from '@wp/core/guests/names';
import { randomPublicId } from '@wp/core/tokens';
import type { Db, DbClient, Prisma } from '@wp/db';
import type { z } from 'zod';
import { ActivityLog } from '../../infra/activity-log.js';
import { DB } from '../../infra/tokens.js';
import {
  lockHouseholds,
  lockPlans,
  lockWedding,
  transact,
  type Tx,
} from '../../infra/transaction.js';
import { InvitesService } from '../invites/invites.service.js';
import { carryReminders } from '../reminders/reminder-keys.js';
import { userActor } from './actor.js';
import { GuestsService, toPhone, type Caller, assertLocale } from './guests.service.js';
import { linkStatus } from './household-view.js';
import { planRuleRewrite, rewriteRulesForMerge, rewriteRulesForSplit } from './rules.js';

const include = {
  eventInvites: true,
  inviteTokens: { select: { revokedAt: true } },
  messages: { orderBy: { updatedAt: 'asc' } },
  guests: {
    where: { deletedAt: null },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    include: { responses: { select: { status: true } } },
  },
} satisfies Prisma.HouseholdInclude;

type Row = Prisma.HouseholdGetPayload<{ include: typeof include }>;
type MergeInput = z.output<typeof mergeHouseholdsSchema>;
type Overrides = Pick<MergeInput, 'name' | 'preferredLocale' | 'phone' | 'email'>;

const TEXT_LIMIT = 1000;

const current = async (client: DbClient, weddingId: string, id: string): Promise<Row> => {
  const row = await client.household.findFirst({
    where: { id, weddingId, deletedAt: null },
    include,
  });
  if (!row) throw new AppError('not_found');
  return row;
};

const hasAnswers = (guests: Row['guests']) =>
  guests.some((g) => g.responses.some((r) => r.status !== 'pending'));

const earliest = (a: Date | null, b: Date | null) => (a && b ? (a < b ? a : b) : (a ?? b));
const latest = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : (a ?? b));

/** Every different text, so a merge loses none of them. */
const combine = (...texts: (string | null | undefined)[]) =>
  [...new Set(texts.filter((v): v is string => Boolean(v)))].join('\n') || null;

interface MergePlan {
  target: Row;
  source: Row;
  fields: {
    name: string;
    preferredLocale: Row['preferredLocale'];
    phoneE164: string | null;
    email: string | null;
    note: string | null;
    plusOnesAllowed: number;
    emailOptOutAt: Date | null;
  };
  message: string | null;
  eventIds: string[];
  preview: MergePreviewDto;
}

@Injectable()
export class HouseholdsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
    private readonly guests: GuestsService,
    private readonly invites: InvitesService,
  ) {}

  /**
   * The named people leave into a new household. The link stays with those who remain; the new
   * household gets its own when the old one had a working link.
   */
  async split(
    caller: Caller,
    householdId: string,
    input: z.output<typeof splitHouseholdSchema>,
  ): Promise<SplitResultDto> {
    const { wedding } = caller.context;
    const phoneE164 = toPhone(input.phone, wedding.timezone);
    assertLocale(wedding, input.preferredLocale);
    const createdId = randomUUID();
    await transact(this.db, async (tx) => {
      await lockWedding(tx, wedding.id);
      await lockHouseholds(tx, [householdId]);
      const original = await current(tx, wedding.id, householdId);
      if (original.version !== input.version) throw new AppError('stale_version');
      const movers = original.guests.filter((g) => input.guestIds.includes(g.id));
      if (movers.length !== input.guestIds.length) throw new AppError('not_found');
      const stayers = original.guests.filter((g) => !input.guestIds.includes(g.id));
      if (stayers.length === 0) {
        throw new AppError('validation_failed', 'Somebody has to stay', [
          { path: 'guestIds', message: 'cannot_move_all' },
        ]);
      }

      const movedPlusOnes = movers.filter((g) => g.isPlusOne).length;
      const stayingPlusOnes = stayers.filter((g) => g.isPlusOne).length;
      const allowed = input.plusOnesAllowed ?? movedPlusOnes;
      const email = input.email ?? null;
      await tx.household.create({
        data: {
          id: createdId,
          weddingId: wedding.id,
          publicId: randomPublicId(),
          splitFromId: householdId,
          name: input.name ?? defaultHouseholdName(movers),
          preferredLocale:
            input.preferredLocale === undefined ? original.preferredLocale : input.preferredLocale,
          phoneE164: phoneE164 ?? null,
          email,
          // An address that asked for silence keeps it, whichever household carries it.
          emailOptOutAt: email && email === original.email ? original.emailOptOutAt : null,
          plusOnesAllowed: allowed,
          respondedAt: hasAnswers(movers) ? (original.respondedAt ?? new Date()) : null,
          eventInvites: {
            create: original.eventInvites.map(({ eventId }) => ({ eventId })),
          },
        },
      });
      for (const guest of movers) {
        await this.guests.moveGuest(tx, wedding.id, guest.id, createdId);
      }
      // A name nobody typed follows the people who are left.
      const renamed =
        original.name === defaultHouseholdName(original.guests)
          ? { name: defaultHouseholdName(stayers) }
          : {};
      await tx.household.update({
        where: { id: householdId },
        data: {
          ...renamed,
          plusOnesAllowed: Math.max(stayingPlusOnes, original.plusOnesAllowed - allowed),
          respondedAt: hasAnswers(stayers) ? original.respondedAt : null,
          version: { increment: 1 },
        },
      });
      if (linkStatus(original.inviteTokens) === 'active') {
        await this.invites.createLink(tx, wedding.id, createdId);
      }
      await lockPlans(tx, wedding.id);
      await rewriteRulesForSplit(tx, wedding.id, {
        from: householdId,
        to: createdId,
        movedGuestIds: input.guestIds,
      });
      if (email && email === original.email) {
        await carryReminders(tx, householdId, createdId);
      }
      await this.record(tx, caller, 'household.split', householdId, {
        newHouseholdId: createdId,
        guests: movers.length,
      });
    });
    return {
      original: await this.dto(caller, householdId),
      created: await this.dto(caller, createdId),
    };
  }

  private dto(caller: Caller, householdId: string): Promise<HouseholdDto> {
    return this.guests.household(caller, householdId);
  }

  async previewMerge(caller: Caller, targetId: string, sourceId: string): Promise<MergePreviewDto> {
    const plan = await this.planMerge(this.db, caller, targetId, sourceId, {});
    return plan.preview;
  }

  /** Read only; the merge runs it again under the locks, so it does what the preview said. */
  private async planMerge(
    client: DbClient,
    caller: Caller,
    targetId: string,
    sourceId: string,
    overrides: Overrides,
  ): Promise<MergePlan> {
    const { wedding } = caller.context;
    if (targetId === sourceId) {
      throw new AppError('validation_failed', 'Choose two households', [
        { path: 'sourceId', message: 'same_household' },
      ]);
    }
    const target = await current(client, wedding.id, targetId);
    const source = await current(client, wedding.id, sourceId);
    const conflicts: MergePreviewDto['conflicts'] = [];
    const conflict = (
      code: MergePreviewDto['conflicts'][number]['code'],
      kept: string | null = null,
      dropped: string | null = null,
    ) => conflicts.push({ code, kept, dropped });

    const pick = <T extends string>(
      code: 'phone' | 'email' | 'locale',
      chosen: T | null | undefined,
      a: T | null,
      b: T | null,
    ): T | null => {
      const kept = chosen === undefined ? (a ?? b) : chosen;
      const other = [a, b].find((v) => v && v !== kept);
      if (other) conflict(code, kept, other);
      return kept;
    };
    const phoneE164 = pick(
      'phone',
      toPhone(overrides.phone, wedding.timezone),
      target.phoneE164,
      source.phoneE164,
    );
    const email = pick('email', overrides.email, target.email, source.email);
    const preferredLocale = pick(
      'locale',
      overrides.preferredLocale,
      target.preferredLocale,
      source.preferredLocale,
    );

    const note = combine(target.note, source.note);
    if (note && note.length > TEXT_LIMIT) {
      conflict('note', note.slice(0, TEXT_LIMIT), note.slice(TEXT_LIMIT));
    }
    const message = combine(...[...target.messages, ...source.messages].map((m) => m.text));
    if (message && message.length > TEXT_LIMIT) {
      conflict('message', message.slice(0, TEXT_LIMIT), message.slice(TEXT_LIMIT));
    }
    const optOut = earliest(target.emailOptOutAt, source.emailOptOutAt);
    if (optOut) conflict('opted_out');
    if (
      linkStatus(target.inviteTokens) === 'revoked' &&
      linkStatus(source.inviteTokens) === 'active'
    ) {
      conflict('link_revoked');
    }

    const guests = [...target.guests, ...source.guests];
    const plusOnes = guests.filter((g) => g.isPlusOne).length;
    const sum = target.plusOnesAllowed + source.plusOnesAllowed;
    if (sum > MAX_PLUS_ONES) conflict('plus_ones_capped');
    const plusOnesAllowed = Math.max(plusOnes, Math.min(sum, MAX_PLUS_ONES));
    const allowed = guests.length <= LIMITS.maxHouseholdSize;
    if (!allowed) conflict('too_large');

    const targetEvents = target.eventInvites.map((i) => i.eventId);
    const sourceEvents = source.eventInvites.map((i) => i.eventId);
    const eventIds = [...new Set([...targetEvents, ...sourceEvents])];
    const added = (own: string[]) => eventIds.filter((id) => !own.includes(id));
    const addedInvites = [
      ...target.guests.map((g) => ({ guestId: g.id, eventIds: added(targetEvents) })),
      ...source.guests.map((g) => ({ guestId: g.id, eventIds: added(sourceEvents) })),
    ].filter((entry) => entry.eventIds.length > 0);

    const fields = {
      name: overrides.name ?? target.name,
      preferredLocale,
      phoneE164,
      email,
      note: note?.slice(0, TEXT_LIMIT) ?? null,
      plusOnesAllowed,
      emailOptOutAt: optOut,
    };
    return {
      target,
      source,
      fields,
      message: message?.slice(0, TEXT_LIMIT) ?? null,
      eventIds,
      preview: {
        version: target.version,
        sourceVersion: source.version,
        allowed,
        result: {
          name: fields.name,
          preferredLocale,
          phoneE164,
          email,
          plusOnesAllowed,
          eventIds,
          guests: guests.length,
        },
        addedInvites,
        conflicts,
        rules: await planRuleRewrite(client, wedding.id, sourceId, targetId),
      },
    };
  }

  /**
   * Folds `sourceId` into the household of the path. Both working links keep opening the result,
   * and the guest sessions behind them follow their link.
   */
  async merge(caller: Caller, targetId: string, input: MergeInput): Promise<HouseholdDto> {
    const weddingId = caller.context.wedding.id;
    const { sourceId } = input;
    assertLocale(caller.context.wedding, input.preferredLocale);
    await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      await lockHouseholds(tx, [targetId, sourceId]);
      const plan = await this.planMerge(tx, caller, targetId, sourceId, input);
      const { target, source, fields, message } = plan;
      if (target.version !== input.version || source.version !== input.sourceVersion) {
        throw new AppError('stale_version');
      }
      if (!plan.preview.allowed) {
        throw new AppError('limit_reached', 'Household is too large', {
          name: 'household',
          limit: LIMITS.maxHouseholdSize,
        });
      }

      for (const guest of source.guests) {
        await this.guests.moveGuest(tx, weddingId, guest.id, targetId);
      }
      const move = { where: { householdId: sourceId }, data: { householdId: targetId } };
      // Deleted guests too, so they can still be restored.
      await tx.guest.updateMany(move);
      await tx.householdEventInvite.createMany({
        data: plan.eventIds.map((eventId) => ({ householdId: targetId, eventId })),
        skipDuplicates: true,
      });
      await tx.householdEventInvite.deleteMany({ where: { householdId: sourceId } });
      // Only working links move; withdrawn ones stay behind and stay withdrawn.
      await tx.inviteToken.updateMany({
        where: { householdId: sourceId, revokedAt: null },
        data: { householdId: targetId },
      });
      await tx.deliveryLog.updateMany(move);
      await tx.responseRevision.updateMany(move);
      await tx.householdMessage.deleteMany({
        where: { householdId: { in: [targetId, sourceId] } },
      });
      if (message) {
        await tx.householdMessage.create({
          data: { weddingId, householdId: targetId, text: message },
        });
      }
      await tx.household.update({
        where: { id: targetId },
        data: {
          ...fields,
          sentAt: latest(target.sentAt, source.sentAt),
          firstOpenedAt: earliest(target.firstOpenedAt, source.firstOpenedAt),
          lastOpenedAt: latest(target.lastOpenedAt, source.lastOpenedAt),
          respondedAt: latest(target.respondedAt, source.respondedAt),
          version: { increment: 1 },
        },
      });
      await tx.household.update({
        where: { id: sourceId },
        data: { deletedAt: new Date(), mergedIntoId: targetId, version: { increment: 1 } },
      });
      await lockPlans(tx, weddingId);
      await rewriteRulesForMerge(tx, weddingId, sourceId, targetId);
      if (fields.email && fields.email === source.email) {
        await carryReminders(tx, sourceId, targetId);
      }
      await this.record(tx, caller, 'household.merged', targetId, {
        sourceHouseholdId: sourceId,
        guests: source.guests.length,
      });
    });
    return this.dto(caller, targetId);
  }

  private record(
    tx: Tx,
    { context, session }: Caller,
    action: string,
    householdId: string,
    meta: Prisma.InputJsonValue,
  ): Promise<void> {
    return this.activity.record(
      {
        weddingId: context.wedding.id,
        actor: userActor(session),
        action,
        entityType: 'household',
        entityId: householdId,
        meta,
      },
      tx,
    );
  }
}
