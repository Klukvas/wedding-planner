import { Inject, Injectable } from '@nestjs/common';
import type {
  GuestViewDto,
  removePlusOneSchema,
  ResponseChange,
  setResponsesSchema,
  submitRsvpSchema,
  withdrawDietarySchema,
} from '@wp/core/contracts/rsvp';
import { AppError } from '@wp/core/errors';
import { answersOpen } from '@wp/core/guests/rsvp-state';
import { fromDbDate } from '@wp/core/time';
import type { Db, Prisma, Wedding } from '@wp/db';
import type { z } from 'zod';
import type { GuestContext } from '../../access/types.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import {
  lockHouseholds,
  lockPlans,
  lockWedding,
  transact,
  type Tx,
} from '../../infra/transaction.js';
import { userActor } from '../guests/actor.js';
import { saveDietary, withdrawDietary } from '../guests/dietary.js';
import { eraseCopiedDayContacts } from '../privacy/day-contacts.js';
import { DietExports } from '../privacy/diet-exports.js';
import { assertHouseholdSize, assertRoomForGuests, type Caller } from '../guests/guests.service.js';
import { releaseGuestSeats } from '../seating/release.js';
import { weddingBrand } from '../studios/brand.js';
import { applyAnswers, fullName, type Author } from './answers.js';
import { guestView, invitedEvents } from './guest-view.js';

type Submit = z.output<typeof submitRsvpSchema>;

const guestAuthor: Author = { type: 'guest' };

const invalid = (path: string, message: string) =>
  new AppError('validation_failed', 'Request validation failed', [{ path, message }]);

function assertOpen(wedding: Pick<Wedding, 'rsvpDeadline' | 'date' | 'timezone'>): void {
  const open = answersOpen({
    deadline: wedding.rsvpDeadline && fromDbDate(wedding.rsvpDeadline),
    weddingDate: fromDbDate(wedding.date),
    timezone: wedding.timezone,
    now: new Date(),
  });
  if (!open) throw new AppError('deadline_passed');
}

const answeredCount = (tx: Tx, householdId: string) =>
  tx.eventResponse.count({
    where: { status: { not: 'pending' }, guest: { householdId, deletedAt: null } },
  });

const members = (tx: Tx, householdId: string) =>
  tx.guest.findMany({
    where: { householdId, deletedAt: null },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    include: { responses: true },
  });

@Injectable()
export class RsvpService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
    private readonly plans: Plans,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly dietExports: DietExports,
  ) {}

  async view(guest: GuestContext): Promise<GuestViewDto> {
    const context = { db: this.db, plans: this.plans, config: this.config };
    const [view, brand] = await Promise.all([
      guestView(this.db, guest.householdId),
      weddingBrand(context, guest.weddingId),
    ]);
    return { ...view, brand };
  }

  /**
   * Locks the household and checks that the page the request comes from shows this very
   * household in its current state (D14).
   */
  private async lockForGuest(tx: Tx, guest: GuestContext) {
    await lockHouseholds(tx, [guest.householdId]);
    return tx.household.findUniqueOrThrow({
      where: { id: guest.householdId },
      include: { wedding: true },
    });
  }

  private assertSamePage(guest: GuestContext, householdPublicId: string): void {
    if (householdPublicId !== guest.householdPublicId) throw new AppError('household_mismatch');
  }

  async submit(guest: GuestContext, input: Submit): Promise<GuestViewDto> {
    this.assertSamePage(guest, input.householdPublicId);
    await transact(
      this.db,
      async (tx) => {
        const household = await this.lockForGuest(tx, guest);
        const repeated = await tx.rsvpSubmission.findUnique({
          where: {
            householdId_idempotencyKey: {
              householdId: household.id,
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        if (repeated) return;
        if (household.version !== input.householdVersion) throw new AppError('stale_version');
        assertOpen(household.wedding);

        const changes = await this.applySubmission(tx, household, input);
        const answered = await answeredCount(tx, household.id);
        await tx.household.update({
          where: { id: household.id },
          data: {
            // A message alone is not yet a reply.
            respondedAt: answered > 0 ? new Date() : household.respondedAt,
            version: { increment: 1 },
          },
        });
        await tx.rsvpSubmission.create({
          data: {
            weddingId: household.weddingId,
            householdId: household.id,
            idempotencyKey: input.idempotencyKey,
          },
        });
        await this.recordGuest(tx, household, 'rsvp.submitted', changes);
      },
      { maxWait: 10_000 },
    );
    return this.view(guest);
  }

  private async applySubmission(
    tx: Tx,
    household: { id: string; weddingId: string; plusOnesAllowed: number },
    input: Submit,
  ): Promise<ResponseChange[]> {
    const events = await invitedEvents(tx, household.id);
    const current = await members(tx, household.id);
    const changes: ResponseChange[] = [];
    const seen = new Set<string>();

    const plusOnes = current.filter((g) => g.isPlusOne).length;
    if (input.plusOnes.length > 0) {
      if (plusOnes + input.plusOnes.length > household.plusOnesAllowed) {
        throw new AppError('plus_one_limit');
      }
      assertHouseholdSize(current.length + input.plusOnes.length);
      await assertRoomForGuests(tx, household.weddingId, input.plusOnes.length);
    }

    const people: { guest: (typeof current)[number]; update: Submit['plusOnes'][number] }[] = [];
    for (const entry of input.guests) {
      const guest = current.find((g) => g.id === entry.guestId);
      if (!guest || seen.has(guest.id)) throw invalid('guestId', 'unknown_guest');
      seen.add(guest.id);
      const { guestId: _id, firstName, lastName, ...rest } = entry;
      const renamed = guest.isPlusOne;
      people.push({
        guest,
        update: {
          ...rest,
          firstName: renamed ? (firstName ?? guest.firstName) : guest.firstName,
          lastName: renamed ? (lastName ?? guest.lastName) : guest.lastName,
        },
      });
    }

    let position = Math.max(-1, ...current.map((g) => g.position));
    for (const entry of input.plusOnes) {
      position += 1;
      // The household's side and group, so the companion sits in the same filters.
      const host = current[0];
      const created = await tx.guest.create({
        data: {
          weddingId: household.weddingId,
          householdId: household.id,
          firstName: entry.firstName,
          lastName: entry.lastName ?? '',
          ageGroup: entry.ageGroup,
          side: host?.side,
          groupName: host?.groupName,
          isPlusOne: true,
          position,
        },
        include: { responses: true },
      });
      changes.push({
        guestId: created.id,
        guestName: fullName(created),
        eventId: null,
        field: 'plusOne',
        from: null,
        to: fullName(created),
      });
      people.push({ guest: created, update: entry });
    }

    for (const { guest, update } of people) {
      const { dietary, ...answers } = update;
      changes.push(...(await applyAnswers(tx, guestAuthor, events, guest, answers)));
      if (!dietary) continue;
      // Without the ticked box nothing of this special category is stored.
      if (!dietary.consent) throw new AppError('consent_required');
      const changed = await saveDietary(tx, {
        weddingId: household.weddingId,
        guestId: guest.id,
        text: dietary.text,
        source: 'guest',
        locale: input.locale,
        consentVersion: dietary.consentVersion,
      });
      if (changed) changes.push(dietaryChange(guest));
    }

    if (input.message !== undefined) {
      const stored = await tx.householdMessage.findFirst({
        where: { householdId: household.id },
        orderBy: { updatedAt: 'desc' },
      });
      if ((stored?.text ?? '') !== input.message) {
        await tx.householdMessage.deleteMany({ where: { householdId: household.id } });
        if (input.message) {
          await tx.householdMessage.create({
            data: {
              weddingId: household.weddingId,
              householdId: household.id,
              text: input.message,
            },
          });
        }
        changes.push({
          guestId: null,
          guestName: null,
          eventId: null,
          field: 'message',
          from: null,
          to: 'changed',
        });
      }
    }
    return changes;
  }

  /** A household takes back a companion it added: the seat frees up, the history stays. */
  async removePlusOne(
    guest: GuestContext,
    input: z.output<typeof removePlusOneSchema>,
  ): Promise<GuestViewDto> {
    this.assertSamePage(guest, input.householdPublicId);
    await transact(this.db, async (tx) => {
      await lockWedding(tx, guest.weddingId);
      const household = await this.lockForGuest(tx, guest);
      const active = await tx.guestSession.findFirst({
        where: {
          id: guest.sessionId,
          weddingId: guest.weddingId,
          expiresAt: { gt: new Date() },
          inviteToken: {
            id: guest.inviteTokenId,
            weddingId: guest.weddingId,
            householdId: guest.householdId,
            revokedAt: null,
            household: { weddingId: guest.weddingId, deletedAt: null, mergedIntoId: null },
          },
        },
        select: { id: true },
      });
      if (!active) throw new AppError('link_revoked');
      if (household.version !== input.householdVersion) throw new AppError('stale_version');
      assertOpen(household.wedding);
      const current = await members(tx, household.id);
      const person = current.find((g) => g.id === input.guestId);
      if (!person) throw new AppError('not_found');
      // Somebody invited by name answers "declined" instead.
      if (!person.isPlusOne) throw new AppError('forbidden');
      if (current.length === 1) throw invalid('guestId', 'cannot_remove_last');
      const { weddingId } = household;
      await lockPlans(tx, weddingId);
      await releaseGuestSeats(tx, weddingId, [person.id]);
      await withdrawDietary(tx, { weddingId, guestId: person.id });
      const deletedAt = new Date();
      await eraseCopiedDayContacts(tx, weddingId, [person.id], deletedAt);
      await tx.guest.update({ where: { id: person.id }, data: { deletedAt } });
      await tx.household.update({
        where: { id: household.id },
        data: { version: { increment: 1 } },
      });
      await this.recordGuest(tx, household, 'rsvp.plus_one_removed', [
        {
          guestId: person.id,
          guestName: fullName(person),
          eventId: null,
          field: 'plusOne',
          from: fullName(person),
          to: null,
        },
      ]);
    });
    await this.dietExports.removeDropped(guest.weddingId);
    return this.view(guest);
  }

  /** Possible at any time, deadline or not. */
  async withdraw(
    guest: GuestContext,
    input: z.output<typeof withdrawDietarySchema>,
  ): Promise<GuestViewDto> {
    this.assertSamePage(guest, input.householdPublicId);
    await transact(this.db, async (tx) => {
      const household = await this.lockForGuest(tx, guest);
      if (household.version !== input.householdVersion) throw new AppError('stale_version');
      const person = await tx.guest.findFirst({
        where: { id: input.guestId, householdId: household.id, deletedAt: null },
      });
      if (!person) throw new AppError('not_found');
      const erased = await withdrawDietary(tx, {
        weddingId: household.weddingId,
        guestId: person.id,
      });
      if (!erased) return;
      await tx.household.update({
        where: { id: household.id },
        data: { version: { increment: 1 } },
      });
      await this.recordGuest(tx, household, 'dietary.withdrawn', [
        dietaryChange(person, 'withdrawn'),
      ]);
    });
    await this.dietExports.removeDropped(guest.weddingId);
    return this.view(guest);
  }

  /** A link preview fetches the page but runs no script, so only real visits are counted. */
  async opened(guest: GuestContext, householdPublicId: string): Promise<void> {
    this.assertSamePage(guest, householdPublicId);
    const now = new Date();
    await this.db.$transaction([
      this.db.household.updateMany({
        where: { id: guest.householdId, firstOpenedAt: null },
        data: { firstOpenedAt: now },
      }),
      this.db.household.update({
        where: { id: guest.householdId },
        data: { lastOpenedAt: now },
      }),
      this.db.guestSession.update({ where: { id: guest.sessionId }, data: { lastSeenAt: now } }),
    ]);
  }

  /** Answers entered by the couple's side on behalf of a household. */
  async setResponses(
    { context, session }: Caller,
    householdId: string,
    input: z.output<typeof setResponsesSchema>,
  ): Promise<void> {
    const weddingId = context.wedding.id;
    await transact(this.db, async (tx) => {
      await lockHouseholds(tx, [householdId]);
      const household = await tx.household.findFirst({
        where: { id: householdId, weddingId, deletedAt: null },
      });
      if (!household) throw new AppError('not_found');
      if (household.version !== input.householdVersion) throw new AppError('stale_version');
      const events = await invitedEvents(tx, householdId);
      const current = await members(tx, householdId);
      const author: Author = { type: 'user', userId: session.user.id };
      const changes: ResponseChange[] = [];
      for (const entry of input.guests) {
        const guest = current.find((g) => g.id === entry.guestId);
        if (!guest) throw new AppError('not_found');
        changes.push(
          ...(await applyAnswers(tx, author, events, guest, { responses: entry.responses })),
        );
      }
      const answered = await answeredCount(tx, householdId);
      await tx.household.update({
        where: { id: householdId },
        data: {
          respondedAt: answered > 0 ? (household.respondedAt ?? new Date()) : null,
          version: { increment: 1 },
        },
      });
      if (changes.length === 0) return;
      await tx.responseRevision.create({
        data: {
          weddingId,
          householdId,
          actorType: 'user',
          actorUserId: session.user.id,
          changes: changes as unknown as Prisma.InputJsonValue,
        },
      });
      await this.activity.record(
        {
          weddingId,
          actor: userActor(session),
          action: 'rsvp.entered',
          entityType: 'household',
          entityId: householdId,
          meta: { changes: changes.length },
        },
        tx,
      );
    });
  }

  private async recordGuest(
    tx: Tx,
    household: { id: string; weddingId: string; name: string },
    action: string,
    changes: ResponseChange[],
  ): Promise<void> {
    if (changes.length === 0) return;
    await tx.responseRevision.create({
      data: {
        weddingId: household.weddingId,
        householdId: household.id,
        actorType: 'guest',
        changes: changes as unknown as Prisma.InputJsonValue,
      },
    });
    await this.activity.record(
      {
        weddingId: household.weddingId,
        actor: { type: 'guest', label: household.name },
        action,
        entityType: 'household',
        entityId: household.id,
        meta: { changes: changes.length },
      },
      tx,
    );
  }
}

const dietaryChange = (
  guest: { id: string; firstName: string; lastName: string },
  to: 'changed' | 'withdrawn' = 'changed',
): ResponseChange => ({
  guestId: guest.id,
  guestName: fullName(guest),
  eventId: null,
  field: 'dietary',
  from: null,
  to,
});
