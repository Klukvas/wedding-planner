import { Inject, Injectable } from '@nestjs/common';
import type { DietaryListDto, dietaryInputSchema } from '@wp/core/contracts/guests';
import { AppError } from '@wp/core/errors';
import type { Db } from '@wp/db';
import type { z } from 'zod';
import { ActivityLog } from '../../infra/activity-log.js';
import { DB } from '../../infra/tokens.js';
import { DietExports } from '../privacy/diet-exports.js';
import { lockHouseholds, transact, type Tx } from '../../infra/transaction.js';
import { userActor } from './actor.js';
import { saveDietary, withdrawDietary } from './dietary.js';
import type { Caller } from './guests.service.js';

/** Dietary notes as seen and written by the couple's side, behind the dietary permission. */
@Injectable()
export class DietaryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
    private readonly dietExports: DietExports,
  ) {}

  async list(weddingId: string): Promise<DietaryListDto> {
    const notes = await this.db.dietaryNote.findMany({
      where: { weddingId, text: { not: null }, guest: { deletedAt: null } },
      include: { guest: { select: { firstName: true, lastName: true } } },
      orderBy: { guestId: 'asc' },
    });
    return {
      notes: notes.map((note) => ({
        guestId: note.guestId,
        guestName: `${note.guest.firstName} ${note.guest.lastName}`.trim(),
        text: note.text!,
        consentSource: note.consentSource!,
        consentAt: note.consentAt!.toISOString(),
      })),
    };
  }

  async save(
    caller: Caller,
    guestId: string,
    input: z.output<typeof dietaryInputSchema>,
  ): Promise<void> {
    if (!input.consentAttested) throw new AppError('consent_required');
    const { wedding } = caller.context;
    await this.change(caller, guestId, 'changed', (tx) =>
      saveDietary(tx, {
        weddingId: wedding.id,
        guestId,
        text: input.text,
        source: 'couple',
        userId: caller.session.user.id,
        locale: input.consent?.locale ?? caller.session.user.locale,
        consentVersion: input.consent?.version,
      }),
    );
  }

  async withdraw(caller: Caller, guestId: string): Promise<void> {
    const weddingId = caller.context.wedding.id;
    const userId = caller.session.user.id;
    await this.change(caller, guestId, 'withdrawn', (tx) =>
      withdrawDietary(tx, { weddingId, guestId, userId }),
    );
    await this.dietExports.removeDropped(weddingId);
  }

  private async change(
    caller: Caller,
    guestId: string,
    to: 'changed' | 'withdrawn',
    write: (tx: Tx) => Promise<boolean>,
  ): Promise<void> {
    const weddingId = caller.context.wedding.id;
    await transact(this.db, async (tx) => {
      const find = () => tx.guest.findFirst({ where: { id: guestId, weddingId, deletedAt: null } });
      const found = await find();
      if (!found) throw new AppError('not_found');
      await lockHouseholds(tx, [found.householdId]);
      // Deleted while we waited: writing now would bring erased data back.
      const guest = await find();
      if (!guest) throw new AppError('not_found');
      await tx.household.update({
        where: { id: guest.householdId },
        data: { version: { increment: 1 } },
      });
      if (!(await write(tx))) return;
      // Neither the history nor the log ever holds the text itself.
      await tx.responseRevision.create({
        data: {
          weddingId,
          householdId: guest.householdId,
          actorType: 'user',
          actorUserId: caller.session.user.id,
          changes: [
            {
              guestId,
              guestName: `${guest.firstName} ${guest.lastName}`.trim(),
              eventId: null,
              field: 'dietary',
              from: null,
              to,
            },
          ],
        },
      });
      await this.activity.record(
        {
          weddingId,
          actor: userActor(caller.session),
          action: 'dietary.changed',
          entityType: 'guest',
          entityId: guestId,
        },
        tx,
      );
    });
  }
}
