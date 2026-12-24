import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { InviteLinkDto, markSentSchema, SendListDto } from '@wp/core/contracts/invites';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import { deriveLinkToken, hashToken } from '@wp/core/tokens';
import type { Db, InviteToken, Prisma } from '@wp/db';
import type { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { lockHouseholds, lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { userActor } from '../guests/actor.js';
import type { Caller } from '../guests/guests.service.js';
import { linkStatus } from '../guests/household-view.js';

const include = {
  inviteTokens: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
  deliveries: { orderBy: { createdAt: 'desc' }, take: 1 },
  guests: { where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.HouseholdInclude;

type Row = Prisma.HouseholdGetPayload<{ include: typeof include }>;

const iso = (value: Date | null) => value?.toISOString() ?? null;

/**
 * Contacts are guest data, and a link opens the household's page: both need access to guests,
 * the link also the right to send invitations.
 */
export const linkVisibility = ({ context }: Caller) => {
  const contacts = can(context.facts, 'guests', 'read');
  return { contacts, url: contacts && can(context.facts, 'invitation', 'write') };
};

/**
 * Household links. A token is re-derived from its row and the server secret, so the couple can
 * copy the same link again while the database holds only its hash.
 */
@Injectable()
export class InvitesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly activity: ActivityLog,
  ) {}

  /** null when the signing key of that link was removed from the configuration. */
  linkFor(row: Pick<InviteToken, 'id' | 'generation' | 'keyVersion'>): string | null {
    const { inviteKeyring, webOrigin } = this.config;
    if (!inviteKeyring.keys.has(row.keyVersion)) return null;
    const token = deriveLinkToken(inviteKeyring, 'invite', row.id, row.generation, row.keyVersion);
    return `${webOrigin}/i/${token}`;
  }

  private newRow(weddingId: string, householdId: string) {
    const id = randomUUID();
    const keyVersion = this.config.inviteKeyring.currentVersion;
    const token = deriveLinkToken(this.config.inviteKeyring, 'invite', id, 1, keyVersion);
    return { id, weddingId, householdId, keyVersion, generation: 1, tokenHash: hashToken(token) };
  }

  private toDto(row: Row, show: { url: boolean }): InviteLinkDto {
    const active = row.inviteTokens.find((t) => !t.revokedAt);
    return {
      householdId: row.id,
      status: linkStatus(row.inviteTokens),
      url: show.url && active ? this.linkFor(active) : null,
      sentAt: iso(row.sentAt),
      firstOpenedAt: iso(row.firstOpenedAt),
      lastOpenedAt: iso(row.lastOpenedAt),
      respondedAt: iso(row.respondedAt),
      lastChannel: row.deliveries[0]?.channel ?? null,
    };
  }

  private async load(weddingId: string, householdId: string): Promise<Row> {
    const row = await this.db.household.findFirst({
      where: { id: householdId, weddingId, deletedAt: null },
      include,
    });
    if (!row) throw new AppError('not_found');
    return row;
  }

  async status(caller: Caller, householdId: string): Promise<InviteLinkDto> {
    const row = await this.load(caller.context.wedding.id, householdId);
    return this.toDto(row, linkVisibility(caller));
  }

  async sendList(caller: Caller): Promise<SendListDto> {
    const { context } = caller;
    const rows = await this.db.household.findMany({
      where: { weddingId: context.wedding.id, deletedAt: null },
      include,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const show = linkVisibility(caller);
    return {
      households: rows.map((row) => ({
        ...this.toDto(row, show),
        name: row.name,
        phoneE164: show.contacts ? row.phoneE164 : null,
        email: show.contacts ? row.email : null,
        preferredLocale: row.preferredLocale,
        guestNames: row.guests.map((g) => `${g.firstName} ${g.lastName}`.trim()),
      })),
    };
  }

  private async withHousehold(
    { context, session }: Caller,
    householdId: string,
    action: string | null,
    work: (tx: Tx) => Promise<void>,
  ): Promise<void> {
    const weddingId = context.wedding.id;
    await transact(this.db, async (tx) => {
      await lockHouseholds(tx, [householdId]);
      const household = await tx.household.findFirst({
        where: { id: householdId, weddingId, deletedAt: null },
      });
      if (!household) throw new AppError('not_found');
      await work(tx);
      if (action) {
        await this.activity.record(
          {
            weddingId,
            actor: userActor(session),
            action,
            entityType: 'household',
            entityId: householdId,
          },
          tx,
        );
      }
    });
  }

  /** A further link for a household, inside the caller's transaction and locks. */
  async createLink(tx: Tx, weddingId: string, householdId: string): Promise<string> {
    const created = await tx.inviteToken.create({ data: this.newRow(weddingId, householdId) });
    return created.id;
  }

  /** The newest link that can still be shown, issued when there is none. */
  async activeOrNew(tx: Tx, weddingId: string, householdId: string): Promise<string> {
    const active = await tx.inviteToken.findFirst({
      where: { householdId, revokedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    if (active && this.config.inviteKeyring.keys.has(active.keyVersion)) return active.id;
    return this.createLink(tx, weddingId, householdId);
  }

  async issue(caller: Caller, householdId: string): Promise<InviteLinkDto> {
    await this.withHousehold(caller, householdId, null, async (tx) => {
      await this.activeOrNew(tx, caller.context.wedding.id, householdId);
    });
    return this.status(caller, householdId);
  }

  private revokeAll(tx: Tx, householdId: string) {
    return tx.inviteToken.updateMany({
      where: { householdId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** The old link stays recognisable as revoked; its guest sessions stop working. */
  async reissue(caller: Caller, householdId: string): Promise<InviteLinkDto> {
    await this.withHousehold(caller, householdId, 'invite.reissued', async (tx) => {
      await this.revokeAll(tx, householdId);
      await tx.inviteToken.create({
        data: this.newRow(caller.context.wedding.id, householdId),
      });
    });
    return this.status(caller, householdId);
  }

  async revoke(caller: Caller, householdId: string): Promise<InviteLinkDto> {
    await this.withHousehold(caller, householdId, 'invite.revoked', async (tx) => {
      await this.revokeAll(tx, householdId);
    });
    return this.status(caller, householdId);
  }

  /** The couple's own note that the link went out through a channel. */
  async markSent(
    caller: Caller,
    householdId: string,
    input: z.output<typeof markSentSchema>,
  ): Promise<InviteLinkDto> {
    const weddingId = caller.context.wedding.id;
    await this.withHousehold(caller, householdId, null, async (tx) => {
      const tokens = await tx.inviteToken.findMany({
        where: { householdId },
        select: { revokedAt: true },
      });
      // Revoking was deliberate; only an explicit new link may replace it.
      if (linkStatus(tokens) === 'revoked') throw new AppError('link_reissue_required');
      const inviteTokenId = await this.activeOrNew(tx, weddingId, householdId);
      await tx.deliveryLog.create({
        data: {
          ...input,
          weddingId,
          householdId,
          inviteTokenId,
          status: 'marked',
          actorUserId: caller.session.user.id,
        },
      });
      if (input.purpose === 'invitation') {
        await tx.household.update({ where: { id: householdId }, data: { sentAt: new Date() } });
      }
    });
    return this.status(caller, householdId);
  }

  /** Links for households that never had one. A revoked household stays without. */
  async issueMissing({ context }: Caller): Promise<number> {
    const weddingId = context.wedding.id;
    return transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      const where = { weddingId, deletedAt: null, inviteTokens: { none: {} } };
      const candidates = await tx.household.findMany({ where, select: { id: true } });
      await lockHouseholds(
        tx,
        candidates.map((h) => h.id),
      );
      const households = await tx.household.findMany({ where, select: { id: true } });
      await tx.inviteToken.createMany({
        data: households.map((h) => this.newRow(weddingId, h.id)),
      });
      return households.length;
    });
  }
}
