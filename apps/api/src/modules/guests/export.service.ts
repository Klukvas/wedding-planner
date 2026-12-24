/**
 * The guest list with answers, dishes and tables. The file is streamed and never stored; the
 * ExportJob row records who took it, and marks one with dietary data with its end date (D17).
 */
import { PassThrough, Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import type { guestExportQuerySchema } from '@wp/core/contracts/guests';
import type { LocalizedText } from '@wp/core/contracts/events';
import { AppError } from '@wp/core/errors';
import { csvLine, exportCell } from '@wp/core/guests/export';
import { can } from '@wp/core/policy';
import { todayIn } from '@wp/core/time';
import type { Db } from '@wp/db';
import ExcelJS from 'exceljs';
import type { z } from 'zod';
import { ActivityLog } from '../../infra/activity-log.js';
import { DB } from '../../infra/tokens.js';
import { fill, mailStrings, type ExportStrings } from '../../mail/messages.js';
import { userActor } from './actor.js';
import type { Caller } from './guests.service.js';

const SENSITIVE_FOR_MS = 86_400_000;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface ExportFile {
  name: string;
  type: string;
  stream: Readable;
}

function* csv(rows: readonly string[][]) {
  // The byte order mark keeps Cyrillic and Polish letters readable in spreadsheet programs.
  yield '\uFEFF';
  for (const row of rows) yield csvLine(row);
}

function workbook(sheetName: string, rows: readonly string[][]): Readable {
  const out = new PassThrough();
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out });
  const write = async () => {
    const sheet = book.addWorksheet(sheetName);
    for (const row of rows) sheet.addRow(row.map(exportCell)).commit();
    sheet.commit();
    await book.commit();
  };
  // Runs while the response is read; awaiting it first would stall on a full stream.
  write().catch((error: Error) => out.destroy(error));
  return out;
}

@Injectable()
export class ExportService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
  ) {}

  async guests(
    { context, session }: Caller,
    query: z.output<typeof guestExportQuerySchema>,
  ): Promise<ExportFile> {
    const { wedding, facts } = context;
    const dietary = Boolean(query.dietary);
    if (dietary && !can(facts, 'dietary', 'read')) throw new AppError('forbidden');

    const now = new Date();
    const expiresAt = dietary ? new Date(now.getTime() + SENSITIVE_FOR_MS) : null;
    const until = expiresAt && todayIn(wedding.timezone, expiresAt);
    const locale = query.locale ?? session.user.locale;
    const rows = await this.rows(wedding, mailStrings(locale).export, locale, until);

    await this.db.$transaction(async (tx) => {
      await tx.exportJob.create({
        data: {
          weddingId: wedding.id,
          kind: query.format === 'csv' ? 'guests_csv' : 'guests_xlsx',
          status: 'done',
          containsSensitive: dietary,
          requestedByUserId: session.user.id,
          startedAt: now,
          finishedAt: now,
          expiresAt,
        },
      });
      await this.activity.record(
        {
          weddingId: wedding.id,
          actor: userActor(session),
          action: 'guests.exported',
          entityType: 'wedding',
          entityId: wedding.id,
          meta: { format: query.format, dietary },
        },
        tx,
      );
    });

    const mark = until ? `-sensitive-delete-after-${until}` : '';
    return {
      name: `guests-${todayIn(wedding.timezone, now)}${mark}.${query.format}`,
      type: query.format === 'csv' ? 'text/csv; charset=utf-8' : XLSX,
      stream:
        query.format === 'csv'
          ? Readable.from(csv(rows))
          : workbook(mailStrings(locale).export.sheet, rows),
    };
  }

  /** `until` is set when the dietary column goes in. */
  private async rows(
    wedding: { id: string; partner1Name: string; partner2Name: string },
    s: ExportStrings,
    locale: 'uk' | 'pl' | 'en',
    until: string | null,
  ): Promise<string[][]> {
    const weddingId = wedding.id;
    const events = await this.db.event.findMany({
      where: { weddingId },
      orderBy: [{ sortOrder: 'asc' }, { date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
      include: { menuOptions: true },
    });
    const households = await this.db.household.findMany({
      where: { weddingId, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        eventInvites: true,
        guests: {
          where: { deletedAt: null },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
          include: {
            responses: true,
            dietaryNote: Boolean(until),
            assignments: {
              where: { elementId: { not: null } },
              include: { element: { select: { tableLabel: true } } },
            },
          },
        },
      },
    });

    const text = (value: unknown) => {
      const words = (value ?? {}) as LocalizedText;
      return words[locale] || words.uk || words.pl || words.en || '';
    };
    const eventName = (event: (typeof events)[number]) =>
      text(event.title) || s.eventKinds[event.kind];
    const sides = { partner1: wedding.partner1Name, partner2: wedding.partner2Name, both: s.both };
    const header = [
      s.household,
      s.firstName,
      s.lastName,
      s.age,
      s.side,
      s.group,
      s.tags,
      s.phone,
      s.email,
      ...events.flatMap((event) =>
        [s.answer, s.dish, s.table].map((column) => fill(column, { event: eventName(event) })),
      ),
      s.transfer,
      s.lodging,
      ...(until ? [fill(s.dietary, { date: until })] : []),
    ];

    const body = households.flatMap((household) => {
      const invited = new Set(household.eventInvites.map((i) => i.eventId));
      return household.guests.map((guest, index) => [
        household.name,
        guest.firstName,
        guest.lastName,
        s.ageGroups[guest.ageGroup],
        guest.side ? sides[guest.side] : '',
        guest.groupName ?? '',
        guest.tags.join(', '),
        // Contacts belong to the household, so they stand on its first line only.
        index === 0 ? (household.phoneE164 ?? '') : '',
        index === 0 ? (household.email ?? '') : '',
        ...events.flatMap((event) => {
          if (!invited.has(event.id)) return [s.notInvited, '', ''];
          const response = guest.responses.find((r) => r.eventId === event.id);
          const dish = event.menuOptions.find((o) => o.id === response?.menuOptionId);
          const seat = guest.assignments.find((a) => a.eventId === event.id);
          return [
            s[response?.status ?? 'pending'],
            dish ? text(dish.label) : '',
            seat?.element?.tableLabel ?? '',
          ];
        }),
        guest.needsTransfer ? s.yes : '',
        guest.needsLodging ? s.yes : '',
        ...(until ? [guest.dietaryNote?.text ?? ''] : []),
      ]);
    });
    return [header, ...body];
  }
}
