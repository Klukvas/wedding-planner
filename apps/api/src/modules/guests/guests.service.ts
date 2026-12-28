import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type {
  bulkGuestsSchema,
  AddedGuestDto,
  BulkResultDto,
  createGuestSchema,
  createHouseholdSchema,
  GuestListDto,
  GuestRemovalConfirmation,
  GuestRemovalImpact,
  guestListQuerySchema,
  HouseholdDto,
  updateGuestSchema,
  updateHouseholdSchema,
} from '@wp/core/contracts/guests';
import { AppError } from '@wp/core/errors';
import { countryForTimezone } from '@wp/core/guests/cities';
import { filterHouseholds } from '@wp/core/guests/filters';
import { parsePhone } from '@wp/core/guests/import-values';
import { defaultHouseholdName } from '@wp/core/guests/names';
import { can } from '@wp/core/policy';
import { randomPublicId } from '@wp/core/tokens';
import type { Db, Prisma } from '@wp/db';
import type { z } from 'zod';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { WeddingAccessService } from '../../access/wedding-access.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { DB } from '../../infra/tokens.js';
import {
  lockHouseholds,
  lockPlans,
  lockWedding,
  transact,
  type Tx,
} from '../../infra/transaction.js';
import { releaseGuestSeats } from '../seating/release.js';
import { fullName } from '../rsvp/answers.js';
import { userActor } from './actor.js';
import { guestStatistics, loadHouseholds } from './household-view.js';
import { withdrawDietary } from './dietary.js';
import { eraseCopiedDayContacts } from '../privacy/day-contacts.js';
import { DietExports } from '../privacy/diet-exports.js';
import { lockGuestAccess, needsRemovalConfirmation } from './removal.js';
import { countSeated, freeSeats } from './seats.js';

type GuestInput = z.output<typeof createGuestSchema>;

export interface Caller {
  context: WeddingContext;
  session: SessionContext;
}

const dietaryVisible = ({ context }: Caller) => ({
  dietary: can(context.facts, 'dietary', 'read'),
});

/** Messages go out only in the languages of the wedding, so another one would be a promise. */
export function assertLocale(wedding: { locales: string[] }, locale: string | null | undefined) {
  if (!locale || wedding.locales.includes(locale)) return;
  throw new AppError('validation_failed', 'Request validation failed', [
    { path: 'preferredLocale', message: 'locale_not_enabled' },
  ]);
}

export function toPhone(value: string | null | undefined, timezone: string) {
  if (value === undefined) return undefined;
  if (!value) return null;
  const phone = parsePhone(value, countryForTimezone(timezone));
  if (phone) return phone;
  throw new AppError('validation_failed', 'Request validation failed', [
    { path: 'phone', message: 'invalid_phone' },
  ]);
}

export async function assertRoomForGuests(tx: Tx, weddingId: string, add: number): Promise<void> {
  const used = await tx.guest.count({ where: { weddingId, deletedAt: null } });
  if (used + add > LIMITS.maxGuestsPerWedding) {
    throw new AppError('limit_reached', 'Guest limit reached', {
      name: 'guests',
      limit: LIMITS.maxGuestsPerWedding,
    });
  }
}

export function assertHouseholdSize(size: number): void {
  if (size > LIMITS.maxHouseholdSize) {
    throw new AppError('limit_reached', 'Household is too large', {
      name: 'household',
      limit: LIMITS.maxHouseholdSize,
    });
  }
}

/** The ids of the given events, or of all events of the wedding when none are given. */
export async function eventIdsOf(
  tx: Tx,
  weddingId: string,
  wanted: string[] | undefined,
): Promise<string[]> {
  const events = await tx.event.findMany({
    where: { weddingId, ...(wanted ? { id: { in: wanted } } : {}) },
    select: { id: true },
  });
  if (wanted && events.length !== new Set(wanted).size) throw new AppError('not_found');
  return events.map((e) => e.id);
}

const needsConfirmation = (seats: number) =>
  new AppError('confirmation_required', 'Seats would be freed', { seats });

@Injectable()
export class GuestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
    private readonly dietExports: DietExports,
    private readonly access: WeddingAccessService,
  ) {}

  async list(caller: Caller, query: z.output<typeof guestListQuerySchema>): Promise<GuestListDto> {
    const weddingId = caller.context.wedding.id;
    const options = dietaryVisible(caller);
    const households = await loadHouseholds(this.db, { weddingId, deletedAt: null }, options);
    const { totals, counters } = await guestStatistics(this.db, weddingId, households);
    const source = query.deleted
      ? await loadHouseholds(
          this.db,
          {
            weddingId,
            mergedIntoId: null,
            OR: [{ deletedAt: { not: null } }, { guests: { some: { deletedAt: { not: null } } } }],
          },
          options,
          { deletedAt: { not: null } },
        )
      : households;
    const matching = filterHouseholds(source, query);
    const guests = households.flatMap((h) => h.guests);
    const unique = (values: string[]) => [...new Set(values)].sort();
    return {
      households: matching,
      matched: matching.reduce((sum, h) => sum + h.guests.length, 0),
      totals,
      counters,
      groups: unique(guests.flatMap((g) => (g.groupName ? [g.groupName] : []))),
      tags: unique(guests.flatMap((g) => g.tags)),
    };
  }

  async household(caller: Caller, householdId: string): Promise<HouseholdDto> {
    const [household] = await loadHouseholds(
      this.db,
      { id: householdId, weddingId: caller.context.wedding.id },
      dietaryVisible(caller),
    );
    if (!household) throw new AppError('not_found');
    return household;
  }

  async createHousehold(
    caller: Caller,
    input: z.output<typeof createHouseholdSchema>,
  ): Promise<HouseholdDto> {
    const { wedding } = caller.context;
    const { guests, eventIds, phone, name, ...fields } = input;
    const phoneE164 = toPhone(phone, wedding.timezone);
    assertLocale(wedding, fields.preferredLocale);
    const id = randomUUID();
    await transact(this.db, async (tx) => {
      await lockWedding(tx, wedding.id);
      await assertRoomForGuests(tx, wedding.id, guests.length);
      const events = await eventIdsOf(tx, wedding.id, eventIds);
      await tx.household.create({
        data: {
          ...fields,
          id,
          weddingId: wedding.id,
          publicId: randomPublicId(),
          name: name ?? defaultHouseholdName(guests),
          phoneE164,
          eventInvites: { create: events.map((eventId) => ({ eventId })) },
        },
      });
      await tx.guest.createMany({
        data: guests.map((guest, position) => ({
          ...guest,
          weddingId: wedding.id,
          householdId: id,
          position,
        })),
      });
      await this.record(tx, caller, 'household.created', 'household', id);
    });
    return this.household(caller, id);
  }

  /**
   * A cabinet form filled from an older state would undo what the family answered meanwhile,
   * so it is refused and the current state goes back with the refusal.
   */
  private async staleVersion(tx: Tx, caller: Caller, householdId: string): Promise<AppError> {
    const [household] = await loadHouseholds(
      tx,
      { id: householdId, weddingId: caller.context.wedding.id },
      dietaryVisible(caller),
    );
    return new AppError('stale_version', 'The household changed meanwhile', { household });
  }

  /** Locks the household and fails with 404 unless it is a current one of this wedding. */
  private async lockOwn(tx: Tx, weddingId: string, householdId: string) {
    await lockHouseholds(tx, [householdId]);
    const household = await tx.household.findFirst({
      where: { id: householdId, weddingId, deletedAt: null },
      include: { eventInvites: true, guests: { where: { deletedAt: null } } },
    });
    if (!household) throw new AppError('not_found');
    return household;
  }

  async updateHousehold(
    caller: Caller,
    householdId: string,
    input: z.output<typeof updateHouseholdSchema>,
  ): Promise<HouseholdDto> {
    const { wedding } = caller.context;
    const { eventIds, phone, version, confirm, ...fields } = input;
    const phoneE164 = toPhone(phone, wedding.timezone);
    await transact(this.db, async (tx) => {
      const household = await this.lockOwn(tx, wedding.id, householdId);
      if (version !== household.version) throw await this.staleVersion(tx, caller, householdId);
      // One that was disabled after it was chosen stays until somebody changes it.
      if (fields.preferredLocale !== household.preferredLocale) {
        assertLocale(wedding, fields.preferredLocale);
      }
      if (eventIds) {
        const wanted = await eventIdsOf(tx, wedding.id, eventIds);
        const current = household.eventInvites.map((i) => i.eventId);
        const removed = current.filter((id) => !wanted.includes(id));
        if (removed.length > 0) {
          const guestIds = household.guests.map((g) => g.id);
          await lockPlans(tx, wedding.id);
          const seats = await countSeated(tx, guestIds, removed);
          if (seats > 0 && !confirm) throw needsConfirmation(seats);
          await freeSeats(tx, guestIds, removed);
          await tx.householdEventInvite.deleteMany({
            where: { householdId, eventId: { in: removed } },
          });
        }
        await tx.householdEventInvite.createMany({
          data: wanted.map((eventId) => ({ householdId, eventId })),
          skipDuplicates: true,
        });
      }
      await tx.household.update({
        where: { id: householdId },
        data: { ...fields, phoneE164, version: { increment: 1 } },
      });
      await this.record(tx, caller, 'household.updated', 'household', householdId, {
        fields: Object.keys(input),
      });
    });
    return this.household(caller, householdId);
  }

  async deleteHousehold(
    caller: Caller,
    householdId: string,
    confirmation: GuestRemovalConfirmation,
  ): Promise<void> {
    const weddingId = caller.context.wedding.id;
    await transact(this.db, async (tx) => {
      const current = await lockGuestAccess(
        tx,
        this.access,
        caller.context,
        caller.session.user.id,
        'delete',
      );
      const household = await this.lockOwn(tx, weddingId, householdId);
      await this.softDelete(tx, { ...caller, context: current }, weddingId, {
        guestIds: household.guests.map((g) => g.id),
        householdIds: [householdId],
        confirmation,
      });
    });
    await this.dietExports.removeDropped(weddingId);
  }

  /** Households named here go away whole; other households only when they become empty. */
  private async softDelete(
    tx: Tx,
    caller: Caller,
    weddingId: string,
    selection: {
      guestIds: string[];
      householdIds: string[];
      singleGuest?: boolean;
      confirmation: GuestRemovalConfirmation;
    },
  ): Promise<{ guests: number; households: number }> {
    const { guestIds, householdIds, confirmation } = selection;
    await lockPlans(tx, weddingId);
    const seats = await countSeated(tx, guestIds);
    const notes = await tx.dietaryNote.findMany({
      where: { guestId: { in: guestIds }, text: { not: null } },
      select: { guestId: true },
    });
    const dayContacts = await tx.dayContact.count({
      where: { weddingId, guestId: { in: guestIds } },
    });
    const actual = {
      seats,
      dietaryNotes: notes.length,
      dayContacts,
      guestIds: selection.singleGuest ? undefined : guestIds,
    };
    if (needsRemovalConfirmation(confirmation, actual)) {
      const impact: GuestRemovalImpact = { seats, dietaryNotes: notes.length };
      if (can(caller.context.facts, 'timeline', 'read')) impact.dayContacts = dayContacts;
      if (actual.guestIds) {
        const people = await tx.guest.findMany({
          where: { weddingId, id: { in: guestIds } },
          select: { id: true, firstName: true, lastName: true },
          orderBy: [{ householdId: 'asc' }, { position: 'asc' }],
        });
        impact.guestIds = people.map((g) => g.id);
        impact.guestNames = people.map(fullName);
      }
      throw new AppError('confirmation_required', 'Data would be lost', impact);
    }
    await releaseGuestSeats(tx, weddingId, guestIds);
    for (const { guestId } of notes) {
      await withdrawDietary(tx, { weddingId, guestId, userId: caller.session.user.id });
    }
    // One timestamp for both, so restoring a household brings back what left with it.
    const deletedAt = new Date();
    await eraseCopiedDayContacts(tx, weddingId, guestIds, deletedAt, caller.session.user.id);
    const touched = await tx.guest.findMany({
      where: { id: { in: guestIds } },
      select: { householdId: true },
      distinct: ['householdId'],
    });
    const { count } = await tx.guest.updateMany({
      where: { id: { in: guestIds } },
      data: { deletedAt },
    });
    const emptied = await tx.household.findMany({
      where: {
        id: { in: touched.map((g) => g.householdId) },
        guests: { none: { deletedAt: null } },
      },
      select: { id: true },
    });
    const gone = [...new Set([...householdIds, ...emptied.map((h) => h.id)])];
    await tx.household.updateMany({ where: { id: { in: gone } }, data: { deletedAt } });
    await tx.household.updateMany({
      where: { id: { in: [...touched.map((g) => g.householdId), ...gone] } },
      data: { version: { increment: 1 } },
    });
    for (const id of guestIds) await this.record(tx, caller, 'guest.deleted', 'guest', id);
    return { guests: count, households: gone.length };
  }

  async restoreHousehold(caller: Caller, householdId: string): Promise<HouseholdDto> {
    const weddingId = caller.context.wedding.id;
    await transact(this.db, async (tx) => {
      await lockGuestAccess(tx, this.access, caller.context, caller.session.user.id, 'write');
      await lockHouseholds(tx, [householdId]);
      const household = await tx.household.findFirst({
        where: { id: householdId, weddingId, mergedIntoId: null, deletedAt: { not: null } },
      });
      if (!household) throw new AppError('not_found');
      const where = { weddingId, householdId, deletedAt: household.deletedAt };
      const returning = await tx.guest.findMany({ where, select: { id: true } });
      await assertRoomForGuests(tx, weddingId, returning.length);
      const present = await tx.guest.count({ where: { householdId, deletedAt: null } });
      assertHouseholdSize(present + returning.length);
      await this.restorePeople(tx, caller, returning);
      await tx.household.update({
        where: { id: householdId },
        data: { deletedAt: null, version: { increment: 1 } },
      });
      await this.record(tx, caller, 'household.restored', 'household', householdId);
    });
    return this.household(caller, householdId);
  }

  async addGuest(caller: Caller, householdId: string, input: GuestInput): Promise<AddedGuestDto> {
    const weddingId = caller.context.wedding.id;
    const createdGuestId = await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      const household = await this.lockOwn(tx, weddingId, householdId);
      await assertRoomForGuests(tx, weddingId, 1);
      assertHouseholdSize(household.guests.length + 1);
      const position = Math.max(-1, ...household.guests.map((g) => g.position)) + 1;
      const guest = await tx.guest.create({
        data: { ...input, weddingId, householdId, position },
      });
      await this.bump(tx, householdId);
      await this.record(tx, caller, 'guest.created', 'guest', guest.id);
      return guest.id;
    });
    return { ...(await this.household(caller, householdId)), createdGuestId };
  }

  private async findGuest(tx: Tx, weddingId: string, guestId: string, deleted = false) {
    const guest = await tx.guest.findFirst({
      where: { id: guestId, weddingId, deletedAt: deleted ? { not: null } : null },
    });
    if (!guest) throw new AppError('not_found');
    return guest;
  }

  async updateGuest(
    caller: Caller,
    guestId: string,
    { householdVersion, ...fields }: z.output<typeof updateGuestSchema>,
  ): Promise<HouseholdDto> {
    const weddingId = caller.context.wedding.id;
    const householdId = await transact(this.db, async (tx) => {
      const { householdId } = await this.findGuest(tx, weddingId, guestId);
      await lockHouseholds(tx, [householdId]);
      // Deleted or moved while we waited for the household.
      const guest = await this.findGuest(tx, weddingId, guestId);
      const { version } = await tx.household.findUniqueOrThrow({
        where: { id: guest.householdId },
        select: { version: true },
      });
      if (guest.householdId !== householdId || version !== householdVersion) {
        throw await this.staleVersion(tx, caller, guest.householdId);
      }
      await this.bump(tx, householdId);
      await tx.guest.update({ where: { id: guestId }, data: fields });
      await this.record(tx, caller, 'guest.updated', 'guest', guestId, {
        fields: Object.keys(fields),
      });
      return householdId;
    });
    return this.household(caller, householdId);
  }

  async deleteGuest(
    caller: Caller,
    guestId: string,
    confirmation: GuestRemovalConfirmation,
  ): Promise<void> {
    const weddingId = caller.context.wedding.id;
    await transact(this.db, async (tx) => {
      const current = await lockGuestAccess(
        tx,
        this.access,
        caller.context,
        caller.session.user.id,
        'delete',
      );
      const { householdId } = await this.findGuest(tx, weddingId, guestId);
      await lockHouseholds(tx, [householdId]);
      await this.findGuest(tx, weddingId, guestId);
      await this.softDelete(tx, { ...caller, context: current }, weddingId, {
        guestIds: [guestId],
        householdIds: [],
        singleGuest: true,
        confirmation,
      });
    });
    await this.dietExports.removeDropped(weddingId);
  }

  private async restorePeople(tx: Tx, caller: Caller, guests: { id: string }[]) {
    const weddingId = caller.context.wedding.id;
    const ids = guests.map((guest) => guest.id);
    // An older release may have left published copies behind when it removed the guests.
    await eraseCopiedDayContacts(tx, weddingId, ids, new Date(), caller.session.user.id);
    await tx.guest.updateMany({
      where: { weddingId, id: { in: ids } },
      data: { deletedAt: null },
    });
  }

  private async restoreGuests(
    tx: Tx,
    caller: Caller,
    weddingId: string,
    guests: { id: string; householdId: string }[],
  ): Promise<{ guests: number; households: number }> {
    const householdIds = [...new Set(guests.map((g) => g.householdId))];
    await lockHouseholds(tx, householdIds);
    const households = await tx.household.findMany({
      where: { id: { in: householdIds } },
      select: { id: true, mergedIntoId: true, guests: { where: { deletedAt: null } } },
    });
    // A merged household is gone for good; reviving it would undo the merge.
    if (households.some((h) => h.mergedIntoId)) throw new AppError('not_found');
    await assertRoomForGuests(tx, weddingId, guests.length);
    for (const household of households) {
      const returning = guests.filter((g) => g.householdId === household.id).length;
      assertHouseholdSize(household.guests.length + returning);
    }
    await this.restorePeople(tx, caller, guests);
    await tx.household.updateMany({
      where: { id: { in: householdIds } },
      data: { deletedAt: null, version: { increment: 1 } },
    });
    for (const { id } of guests) await this.record(tx, caller, 'guest.restored', 'guest', id);
    return { guests: guests.length, households: householdIds.length };
  }

  async restoreGuest(caller: Caller, guestId: string): Promise<HouseholdDto> {
    const weddingId = caller.context.wedding.id;
    const householdId = await transact(this.db, async (tx) => {
      await lockGuestAccess(tx, this.access, caller.context, caller.session.user.id, 'write');
      const guest = await this.findGuest(tx, weddingId, guestId, true);
      await this.restoreGuests(tx, caller, weddingId, [guest]);
      return guest.householdId;
    });
    return this.household(caller, householdId);
  }

  async bulk(caller: Caller, input: z.output<typeof bulkGuestsSchema>): Promise<BulkResultDto> {
    const { wedding } = caller.context;
    const result = await transact(
      this.db,
      async (tx) => {
        const current = await lockGuestAccess(
          tx,
          this.access,
          caller.context,
          caller.session.user.id,
          input.action === 'delete' ? 'delete' : 'write',
        );
        // Households are locked before anything is decided from their members: a companion
        // being added by the guest right now must be seen.
        const households = await tx.household.findMany({
          where: {
            weddingId: wedding.id,
            OR: [
              { id: { in: input.householdIds } },
              { guests: { some: { id: { in: input.guestIds } } } },
            ],
          },
          select: { id: true },
        });
        await lockHouseholds(
          tx,
          households.map((h) => h.id),
        );
        const { guests, householdIds } = await this.selected(tx, wedding.id, input);
        const guestIds = guests.map((g) => g.id);

        if (input.action === 'restore') {
          return this.restoreGuests(tx, caller, wedding.id, guests);
        }
        if (input.action === 'delete') {
          return this.softDelete(tx, { ...caller, context: current }, wedding.id, {
            guestIds,
            householdIds: input.householdIds,
            confirmation: input,
          });
        }
        if (input.action === 'tags') {
          for (const guest of guests) {
            const tags = [...new Set([...guest.tags, ...input.add])].filter(
              (tag) => !input.remove.includes(tag),
            );
            if (tags.length > LIMITS.maxTagsPerGuest) {
              throw new AppError('limit_reached', 'Too many tags', {
                name: 'tags',
                limit: LIMITS.maxTagsPerGuest,
              });
            }
            await tx.guest.update({ where: { id: guest.id }, data: { tags } });
          }
        } else {
          // Invitations belong to the household, so they apply to all of its members.
          const members = await tx.guest.findMany({
            where: { householdId: { in: householdIds }, deletedAt: null },
            select: { id: true },
          });
          const eventIds = await eventIdsOf(tx, wedding.id, input.eventIds);
          if (input.action === 'invite') {
            await tx.householdEventInvite.createMany({
              data: householdIds.flatMap((householdId) =>
                eventIds.map((eventId) => ({ householdId, eventId })),
              ),
              skipDuplicates: true,
            });
          } else {
            const ids = members.map((g) => g.id);
            await lockPlans(tx, wedding.id);
            const seats = await countSeated(tx, ids, eventIds);
            if (seats > 0 && !input.confirm) throw needsConfirmation(seats);
            await freeSeats(tx, ids, eventIds);
            await tx.householdEventInvite.deleteMany({
              where: { householdId: { in: householdIds }, eventId: { in: eventIds } },
            });
          }
        }
        await tx.household.updateMany({
          where: { id: { in: householdIds } },
          data: { version: { increment: 1 } },
        });
        await this.record(tx, caller, `guests.bulk_${input.action}`, 'guest', undefined, {
          guests: guestIds.length,
        });
        return { guests: guestIds.length, households: householdIds.length };
      },
      { timeout: 30_000 },
    );
    if (input.action === 'delete') await this.dietExports.removeDropped(wedding.id);
    return result;
  }

  /**
   * The guests a bulk action names, directly or through their household; anything unknown is
   * a 404. Restoring a household brings back only those who left together with it.
   */
  private async selected(tx: Tx, weddingId: string, input: z.output<typeof bulkGuestsSchema>) {
    const restoring = input.action === 'restore';
    const households = restoring
      ? await tx.household.findMany({
          where: {
            id: { in: input.householdIds },
            weddingId,
            mergedIntoId: null,
            deletedAt: { not: null },
          },
          select: { id: true, deletedAt: true },
        })
      : [];
    const guests = await tx.guest.findMany({
      where: {
        weddingId,
        deletedAt: restoring ? { not: null } : null,
        OR: [
          { id: { in: input.guestIds } },
          ...(restoring
            ? households.map((h) => ({ householdId: h.id, deletedAt: h.deletedAt }))
            : [{ householdId: { in: input.householdIds } }]),
        ],
      },
      select: { id: true, householdId: true, tags: true },
    });
    const foundGuests = new Set(guests.map((g) => g.id));
    const foundHouseholds = new Set(guests.map((g) => g.householdId));
    if (
      input.guestIds.some((id) => !foundGuests.has(id)) ||
      input.householdIds.some((id) => !foundHouseholds.has(id))
    ) {
      throw new AppError('not_found');
    }
    return { guests, householdIds: [...foundHouseholds] };
  }

  /**
   * The only way a guest changes household; split and merge build on it. Answers belong to the
   * guest and travel along. The caller authorizes and runs the transaction.
   */
  async moveGuest(tx: Tx, weddingId: string, guestId: string, targetId: string): Promise<void> {
    const before = await this.findGuest(tx, weddingId, guestId);
    if (before.householdId === targetId) return;
    await lockHouseholds(tx, [before.householdId, targetId]);
    const guest = await this.findGuest(tx, weddingId, guestId);
    const target = await this.lockOwn(tx, weddingId, targetId);
    assertHouseholdSize(target.guests.length + 1);
    const position = Math.max(-1, ...target.guests.map((g) => g.position)) + 1;
    await tx.guest.update({ where: { id: guestId }, data: { householdId: targetId, position } });
    await this.bump(tx, guest.householdId);
    await this.bump(tx, targetId);
  }

  private async bump(tx: Tx, householdId: string): Promise<void> {
    await tx.household.update({ where: { id: householdId }, data: { version: { increment: 1 } } });
  }

  private record(
    tx: Tx,
    { context, session }: Caller,
    action: string,
    entityType: string,
    entityId?: string,
    meta?: Prisma.InputJsonValue,
  ): Promise<void> {
    return this.activity.record(
      {
        weddingId: context.wedding.id,
        actor: userActor(session),
        action,
        entityType,
        entityId,
        meta,
      },
      tx,
    );
  }
}
