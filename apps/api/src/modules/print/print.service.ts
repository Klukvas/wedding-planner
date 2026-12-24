/** Requests for documents: access, plan gate, plan snapshot, queue and download. */
import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  EXPORT_KINDS,
  type createExportSchema,
  type ExportDto,
  type ExportListDto,
  type PrintKind,
} from '@wp/core/contracts/print';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import { safeEqual } from '@wp/core/tokens';
import type { Db, ExportJob, StoredFile } from '@wp/db';
import type { z } from 'zod';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import type { Logger } from '../../common/logger.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { Queues } from '../../infra/queues.js';
import { briefly, dropFile } from '../../infra/stored-files.js';
import { CONFIG, DB, LOGGER } from '../../infra/tokens.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { VersionsService } from '../floor/versions.service.js';
import { userActor } from '../guests/actor.js';
import { EXPORT_JOB, type ExportParams } from './export.worker.js';

const MAX_PENDING = 3;
const LINK_MS = 15 * 60_000;
const LIST_SIZE = 50;

/** Documents that show a hall need one; a seating list without it would have no tables. */
const PLAN_REQUIRED: readonly PrintKind[] = [
  'floor_plan',
  'seating_list',
  'table_cards',
  'place_cards',
  'print_package',
];

export interface Caller {
  context: WeddingContext;
  session: SessionContext;
}

type Row = ExportJob & { file: StoredFile | null };

/**
 * Activity after which a document made earlier may no longer say what the wedding says. The
 * log covers removals too, which the timestamps of the remaining rows would not show.
 */
const SHARED_SOURCES = ['wedding.', 'site.', 'event.'];
const SOURCES = {
  timeline: [...SHARED_SOURCES, 'timeline_item.'],
  hall: [
    ...SHARED_SOURCES,
    'floor.',
    'seating.',
    'guest.',
    'guests.bulk_',
    'guests.imported',
    'household.',
    'rsvp.',
    'menu.',
    'dietary.',
  ],
};
/** Recorded under those names, yet nothing on paper changes with them. */
const UNPRINTED = ['floor.version_deleted', 'seating.rule_saved', 'seating.rule_deleted'];

type Changed = Record<keyof typeof SOURCES, Date | null>;

const sourceOf = (kind: string): keyof typeof SOURCES =>
  kind === 'timeline' ? 'timeline' : 'hall';

/** Whether a queued export would come out as the one asked for now. */
function sameDocument(row: ExportJob, params: ExportParams): boolean {
  const other = row.params as unknown as ExportParams;
  return (['locale', 'paper', 'names', 'dietary', 'allergyNames', 'versionId'] as const).every(
    (key) => other[key] === params[key],
  );
}

@Injectable()
export class PrintService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    private readonly plans: Plans,
    private readonly queues: Queues,
    private readonly versions: VersionsService,
    private readonly activity: ActivityLog,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  private sign(exportId: string, userId: string, expires: number): string {
    return createHmac('sha256', this.config.appSecret)
      .update(`export-download:${exportId}:${userId}:${expires}`)
      .digest('base64url');
  }

  /** A file shows its section, so printing rights alone do not open it. */
  private inSection(caller: Caller, kind: string): boolean {
    return kind !== 'timeline' || can(caller.context.facts, 'timeline', 'read');
  }

  private maySee(caller: Caller, row: ExportJob): boolean {
    return !row.containsSensitive || can(caller.context.facts, 'dietary', 'read');
  }

  private async latestChange(
    db: Db | Tx,
    weddingId: string,
    source: keyof typeof SOURCES,
  ): Promise<Date | null> {
    const entry = await db.activityLog.findFirst({
      where: {
        weddingId,
        action: { notIn: UNPRINTED },
        OR: SOURCES[source].map((prefix) => ({ action: { startsWith: prefix } })),
      },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    return entry?.createdAt ?? null;
  }

  private async changed(weddingId: string, rows: readonly ExportJob[]): Promise<Changed> {
    const latest = async (source: keyof typeof SOURCES) =>
      rows.some((r) => r.status === 'done' && sourceOf(r.kind) === source)
        ? this.latestChange(this.db, weddingId, source)
        : null;
    const [timeline, hall] = await Promise.all([latest('timeline'), latest('hall')]);
    return { timeline, hall };
  }

  private dto(caller: Caller, row: Row, changed: Changed, now = new Date()): ExportDto {
    const params = row.params as unknown as ExportParams;
    const expired = row.expiresAt !== null && row.expiresAt <= now;
    const ready = row.status === 'done' && !expired && row.file && !row.file.deletedAt;
    let downloadUrl: string | null = null;
    if (ready && this.maySee(caller, row)) {
      const expires = Math.min(now.getTime() + LINK_MS, row.expiresAt?.getTime() ?? Infinity);
      const signature = this.sign(row.id, caller.session.user.id, expires);
      downloadUrl = `/api/v1/weddings/${row.weddingId}/exports/${row.id}/download?expires=${expires}&signature=${signature}`;
    }
    return {
      id: row.id,
      kind: row.kind,
      eventId: row.eventId,
      status: row.status,
      progress: row.status === 'done' ? 100 : (params.progress ?? 0),
      errorCode: row.errorCode,
      locale: params.locale,
      paper: params.paper ?? 'a3',
      names: params.names ?? false,
      allergyNames: params.allergyNames ?? false,
      containsSensitive: row.containsSensitive,
      createdAt: row.createdAt.toISOString(),
      finishedAt: row.finishedAt?.toISOString() ?? null,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      expired,
      outdated: row.status === 'done' && (changed[sourceOf(row.kind)] ?? 0) > row.createdAt,
      fileName: row.file?.originalName ?? null,
      sizeBytes: row.file?.sizeBytes ?? null,
      downloadUrl,
    };
  }

  async list(caller: Caller): Promise<ExportListDto> {
    const { id: weddingId, finderEnabled, finderSlug } = caller.context.wedding;
    const [rows, plan] = await Promise.all([
      this.db.exportJob.findMany({
        where: { weddingId, kind: { in: [...EXPORT_KINDS] } },
        include: { file: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: LIST_SIZE,
      }),
      this.plans.forWedding(weddingId),
    ]);
    const visible = rows.filter((row) => this.inSection(caller, row.kind));
    const changed = await this.changed(weddingId, visible);
    return {
      exports: visible.map((row) => this.dto(caller, row, changed)),
      pdfIncluded: plan.features.pdfExport,
      finderSlug: finderEnabled ? finderSlug : null,
    };
  }

  private async find(caller: Caller, exportId: string): Promise<Row> {
    const weddingId = caller.context.wedding.id;
    const row = await this.db.exportJob.findFirst({
      where: { id: exportId, weddingId, kind: { in: [...EXPORT_KINDS] } },
      include: { file: true },
    });
    if (!row) throw new AppError('not_found');
    if (!this.inSection(caller, row.kind)) throw new AppError('forbidden');
    return row;
  }

  async get(caller: Caller, exportId: string): Promise<ExportDto> {
    const row = await this.find(caller, exportId);
    return this.dto(caller, row, await this.changed(caller.context.wedding.id, [row]));
  }

  async create(caller: Caller, input: z.output<typeof createExportSchema>): Promise<ExportDto> {
    const { wedding, facts } = caller.context;
    const { kind } = input;
    if (input.dietary && !can(facts, 'dietary', 'read')) throw new AppError('forbidden');
    if (kind === 'timeline') {
      if (!this.config.features.timeline) throw new AppError('not_found');
      if (!can(facts, 'timeline', 'read')) throw new AppError('forbidden');
      await this.plans.assertFeature(wedding.id, 'timeline');
    }
    if (kind !== 'kitchen_csv') await this.plans.assertFeature(wedding.id, 'pdfExport');

    const eventId = input.eventId ?? null;
    if (eventId) {
      const event = await this.db.event.findFirst({
        where: { id: eventId, weddingId: wedding.id },
        select: { floorPlan: { select: { id: true } } },
      });
      if (!event) throw new AppError('not_found');
      if (PLAN_REQUIRED.includes(kind) && !event.floorPlan) {
        throw new AppError('conflict', 'The event has no floor plan', { reason: 'no_floor_plan' });
      }
    }
    const params: ExportParams = {
      locale: input.locale ?? wedding.defaultLocale,
      paper: input.paper,
      names: input.names,
      dietary: input.dietary,
      allergyNames: input.dietary && input.allergyNames,
      // What is printed is what the hall looked like now, whatever is moved while it renders.
      versionId: null,
      progress: 0,
    };
    if (eventId && PLAN_REQUIRED.concat('kitchen_summary', 'kitchen_csv').includes(kind)) {
      const planned = await this.db.floorPlan.findUnique({ where: { eventId } });
      if (planned) {
        const version = await this.versions.snapshotForExport(
          wedding.id,
          eventId,
          caller.session.user.id,
        );
        params.versionId = version.id;
      }
    }

    const { row, made } = await transact(this.db, async (tx) => {
      await lockWedding(tx, wedding.id);
      // A double click or a repeated submit asks for the file that is already being made.
      const waiting = await tx.exportJob.findMany({
        where: {
          weddingId: wedding.id,
          requestedByUserId: caller.session.user.id,
          kind,
          eventId,
          containsSensitive: input.dietary,
          status: { in: ['queued', 'running'] },
        },
        include: { file: true },
      });
      const same = waiting.find((other) => sameDocument(other, params));
      if (same) {
        const change = await this.latestChange(tx, wedding.id, sourceOf(kind));
        if (!change || change <= same.createdAt) return { row: same, made: false };
      }
      const pending = await tx.exportJob.count({
        where: { weddingId: wedding.id, status: { in: ['queued', 'running'] } },
      });
      if (pending >= MAX_PENDING) {
        throw new AppError('rate_limited', 'Wait for the current exports', { retryAfter: 30 });
      }
      const created = await tx.exportJob.create({
        data: {
          weddingId: wedding.id,
          eventId,
          kind,
          params: { ...params },
          containsSensitive: input.dietary,
          requestedByUserId: caller.session.user.id,
        },
        include: { file: true },
      });
      await this.activity.record(
        {
          weddingId: wedding.id,
          actor: userActor(caller.session),
          action: 'export.requested',
          entityType: 'export',
          entityId: created.id,
          meta: { kind, dietary: input.dietary },
        },
        tx,
      );
      return { row: created, made: true };
    });
    if (made) await this.queues.add('pdf', EXPORT_JOB, { exportId: row.id }, { jobId: row.id });
    return this.dto(caller, row, { timeline: null, hall: null });
  }

  async download(
    caller: Caller,
    exportId: string,
    link: { expires: number; signature: string },
  ): Promise<{ data: Buffer; name: string; type: string }> {
    const expected = this.sign(exportId, caller.session.user.id, link.expires);
    if (link.expires < Date.now() || !safeEqual(expected, link.signature)) {
      throw new AppError('token_invalid', 'The download link has expired');
    }
    const row = await this.find(caller, exportId);
    if (!this.maySee(caller, row)) throw new AppError('forbidden');
    const expired = row.expiresAt !== null && row.expiresAt <= new Date();
    if (row.status !== 'done' || expired || !row.file || row.file.deletedAt) {
      throw new AppError('not_found');
    }
    return {
      data: await this.storage.get(row.file.storageKey),
      name: row.file.originalName ?? 'export',
      type: row.file.mimeType,
    };
  }

  async remove(caller: Caller, exportId: string): Promise<void> {
    const { id } = await this.find(caller, exportId);
    const weddingId = caller.context.wedding.id;
    // Under the lock a file is recorded under: one recorded since the look above goes too.
    const file = await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      const row = await tx.exportJob.findFirst({ where: { id }, include: { file: true } });
      if (!row) return null;
      const held = row.file && !row.file.deletedAt ? row.file : null;
      // The file's row stays until the storage let go of the object.
      if (held) {
        await tx.storedFile.update({ where: { id: held.id }, data: { expiresAt: new Date() } });
      }
      await tx.exportJob.delete({ where: { id } });
      return held;
    });
    if (file) await briefly(dropFile(this.db, this.storage, this.logger, file));
  }
}
