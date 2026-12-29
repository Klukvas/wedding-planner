import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { LOCALES } from '@wp/config/locales';
import type {
  importCommitSchema,
  importPreviewSchema,
  ImportPreviewDto,
  ImportResultDto,
} from '@wp/core/contracts/guests';
import { AppError } from '@wp/core/errors';
import { countryForTimezone } from '@wp/core/guests/cities';
import { findDuplicates, withoutExisting } from '@wp/core/guests/duplicates';
import { guessShape, mapRows, type TableShape } from '@wp/core/guests/import-table';
import { parseGuestText } from '@wp/core/guests/import-text';
import { defaultHouseholdName } from '@wp/core/guests/names';
import { randomPublicId } from '@wp/core/tokens';
import type { Db, DbClient, Wedding } from '@wp/db';
import type { z } from 'zod';
import { ActivityLog } from '../../infra/activity-log.js';
import { heavyWork } from '../../infra/heavy-work.js';
import { DB } from '../../infra/tokens.js';
import { lockWedding, transact } from '../../infra/transaction.js';
import { userActor } from './actor.js';
import { assertRoomForGuests, eventIdsOf, type Caller } from './guests.service.js';
import { readUpload } from './import-files.js';
import { ImportStore, type PreviewOwner } from './import-store.js';

type Stored =
  | { source: 'text'; encoding: null; text: string }
  | { source: 'csv' | 'xlsx'; encoding: string | null; rows: string[][] };

const bounds = {
  maxHouseholdSize: LIMITS.maxHouseholdSize,
  maxTags: LIMITS.maxTagsPerGuest,
};

interface Choice {
  hasHeader?: boolean;
  mapping?: TableShape['mapping'];
}

function parseStored(stored: Stored, wedding: Wedding, choice: Choice) {
  const country = countryForTimezone(wedding.timezone);
  if (stored.source === 'text') {
    return {
      ...parseGuestText(stored.text, country, bounds),
      shape: { hasHeader: false, mapping: {} },
    };
  }
  const guess = guessShape(stored.rows);
  const shape = {
    hasHeader: choice.hasHeader ?? guess.hasHeader,
    mapping: choice.mapping ?? guess.mapping,
  };
  return { ...mapRows(stored.rows, shape, country, bounds), shape };
}

/** A long list takes a while to parse, so it waits its turn; never inside a transaction. */
const parseQueued = (owner: PreviewOwner, stored: Stored, wedding: Wedding, choice: Choice) =>
  heavyWork(async () => parseStored(stored, wedding, choice), undefined, owner.userId);

const existingNames = (db: DbClient, weddingId: string) =>
  db.guest.findMany({
    where: { weddingId, deletedAt: null },
    select: { firstName: true, lastName: true },
  });

const ownerOf = ({ context, session }: Caller): PreviewOwner => ({
  weddingId: context.wedding.id,
  userId: session.user.id,
});

/**
 * Two steps: the preview keeps the source for half an hour (ImportStore), the commit parses it
 * again with the chosen columns. Only the person who made a preview can use it. The activity
 * log entry of a commit is what makes it idempotent.
 */
@Injectable()
export class ImportService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly store: ImportStore,
    private readonly activity: ActivityLog,
  ) {}

  private async source(
    owner: PreviewOwner,
    file: Buffer | undefined,
    input: z.output<typeof importPreviewSchema>,
  ): Promise<{ stored: Stored; importId: string }> {
    if (file) return this.keep(owner, await readUpload(file));
    if (input.text !== undefined) {
      if (input.text.split('\n').length > LIMITS.importMaxRows) {
        throw new AppError('payload_too_large', 'Too many rows', {
          maxRows: LIMITS.importMaxRows,
        });
      }
      return this.keep(owner, { source: 'text', encoding: null, text: input.text });
    }
    // Only a re-mapping keeps the id: a new source must not inherit an earlier commit.
    if (!input.importId) throw new AppError('validation_failed');
    const stored = await this.store.renew<Stored>(owner, input.importId);
    if (!stored) throw new AppError('not_found');
    return { stored, importId: input.importId };
  }

  private async keep(owner: PreviewOwner, stored: Stored) {
    return { stored, importId: await this.store.save(owner, stored) };
  }

  async preview(
    caller: Caller,
    file: Buffer | undefined,
    input: z.output<typeof importPreviewSchema>,
  ): Promise<ImportPreviewDto> {
    const { wedding } = caller.context;
    const owner = ownerOf(caller);
    const { stored, importId } = await this.source(owner, file, input);

    const { households, issues, shape } = await parseQueued(owner, stored, wedding, input);
    const duplicates = findDuplicates(households, await existingNames(this.db, wedding.id));
    const rows = stored.source === 'text' ? [] : stored.rows;
    const width = Math.max(0, ...rows.map((row) => row.length));
    const body = shape.hasHeader ? rows.slice(1) : rows;
    return {
      importId,
      source: stored.source,
      encoding: stored.encoding,
      hasHeader: shape.hasHeader,
      mapping: shape.mapping,
      columns: Array.from({ length: width }, (_, index) => ({
        index,
        header: shape.hasHeader ? (rows[0]?.[index] ?? '') : null,
        sample: body.slice(0, 3).map((row) => row[index] ?? ''),
      })),
      households: households.map((h) => ({
        name: h.name ?? defaultHouseholdName(h.guests),
        phoneE164: h.phoneE164,
        email: h.email,
        plusOnes: h.plusOnes,
        guests: h.guests.map(
          ({ needsTransfer: _transfer, needsLodging: _lodging, ...guest }) => guest,
        ),
      })),
      issues,
      duplicates,
      disabledLocales: LOCALES.filter((locale) => !wedding.locales.includes(locale)).flatMap(
        (locale) => {
          const count = households.filter((h) => h.preferredLocale === locale).length;
          return count > 0 ? [{ locale, households: count }] : [];
        },
      ),
      summary: {
        households: households.length,
        guests: households.reduce((sum, h) => sum + h.guests.length, 0),
        plusOnes: households.reduce((sum, h) => sum + h.plusOnes, 0),
        skippedRows: new Set(issues.filter((i) => i.fatal).map((i) => i.row)).size,
        existingDuplicates: duplicates.filter((d) => d.kind === 'existing').length,
      },
    };
  }

  async commit(
    caller: Caller,
    input: z.output<typeof importCommitSchema>,
  ): Promise<ImportResultDto> {
    const { wedding } = caller.context;
    const owner = ownerOf(caller);
    // Unpacked and parsed before the wedding is locked: the data under one id never changes, and
    // the claim below decides whether this commit may use it.
    const stored = await this.store.read<Stored>(owner, input.importId);
    const parsed = stored && (await parseQueued(owner, stored, wedding, input));

    return transact(
      this.db,
      async (tx) => {
        await lockWedding(tx, wedding.id);
        const done = await tx.activityLog.findFirst({
          where: { weddingId: wedding.id, entityType: 'import', entityId: input.importId },
        });
        if (done) {
          return { ...(done.meta as Omit<ImportResultDto, 'repeated'>), repeated: true };
        }
        // A rollback puts the claimed preview back, so a failed import can be tried again.
        if (!parsed || !(await this.store.claim(tx, owner, input.importId))) {
          throw new AppError('not_found');
        }

        const households = input.skipDuplicates
          ? withoutExisting(parsed.households, await existingNames(tx, wedding.id))
          : parsed.households;
        const count = (list: typeof households) =>
          list.reduce((sum, h) => sum + h.guests.length, 0);
        const result = {
          households: households.length,
          guests: count(households),
          skipped: count(parsed.households) - count(households),
        };
        await assertRoomForGuests(tx, wedding.id, result.guests);
        const eventIds = await eventIdsOf(tx, wedding.id, input.eventIds);

        // Creation time orders the list, so it follows the order of the file.
        const now = Date.now();
        const rows = households.map((h, index) => ({
          ...h,
          id: randomUUID(),
          createdAt: new Date(now + index),
        }));
        await tx.household.createMany({
          data: rows.map((h) => ({
            id: h.id,
            weddingId: wedding.id,
            publicId: randomPublicId(),
            name: h.name ?? defaultHouseholdName(h.guests),
            phoneE164: h.phoneE164,
            email: h.email,
            note: h.note,
            preferredLocale: h.preferredLocale,
            plusOnesAllowed: h.plusOnes,
            createdAt: h.createdAt,
          })),
        });
        await tx.guest.createMany({
          data: rows.flatMap((h) =>
            h.guests.map(({ row: _row, ...guest }, position) => ({
              ...guest,
              weddingId: wedding.id,
              householdId: h.id,
              position,
            })),
          ),
        });
        await tx.householdEventInvite.createMany({
          data: rows.flatMap((h) => eventIds.map((eventId) => ({ householdId: h.id, eventId }))),
        });
        await this.activity.record(
          {
            weddingId: wedding.id,
            actor: userActor(caller.session),
            action: 'guests.imported',
            entityType: 'import',
            entityId: input.importId,
            meta: result,
          },
          tx,
        );
        return { ...result, repeated: false };
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
  }
}
