/** Turns queued exports into files, and deletes the files when their time is up. */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import type { PrintKind } from '@wp/core/contracts/print';
import type { ThemeOverrides } from '@wp/core/contracts/site';
import { AppError, type ErrorCode } from '@wp/core/errors';
import { planBox, planLayout, printTheme, type PaperSize } from '@wp/core/print';
import { todayIn } from '@wp/core/time';
import { Prisma, type Db, type ExportJob } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import type { AppConfig } from '../../config/env.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { JobRegistry, type JobContext } from '../../infra/job-registry.js';
import { Plans } from '../../infra/plans.js';
import {
  abandonUpload,
  activateUpload,
  pendingUpload,
  sweepStoredFiles,
  upload,
} from '../../infra/stored-files.js';
import { CONFIG, DB, LOGGER } from '../../infra/tokens.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { PdfBrowser } from '../../print/browser.js';
import {
  composeHtml,
  kitchenCsv,
  type HallSnapshot,
  type PrintData,
  type PrintOptions,
} from '../../print/compose.js';
import type { DocumentContext } from '../../print/html.js';
import { qrSvg } from '../../print/qr.js';
import { printStrings } from '../../print/strings.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { DATA_REMOVED } from '../privacy/diet-exports.js';
import { PrintDataLoader } from './data.js';

export const EXPORT_JOB = 'export';
const PDF_ATTEMPTS = 2;
const DAY_MS = 86_400_000;
/** Files without health data are kept longer; either way they can be generated again. */
const KEEP_DAYS = 7;
const STALE_MS = 15 * 60_000;
/**
 * Every sheet of a tiled plan carries the whole drawing, so the renderer's memory and time grow
 * with chairs times sheets. A few hundred thousand still render; 1500 real guests stay far below.
 */
const MAX_DRAWN_SHAPES = 500_000;

export interface ExportParams {
  locale: Locale;
  paper: PaperSize;
  names: boolean;
  dietary: boolean;
  allergyNames: boolean;
  versionId: string | null;
  progress: number;
}

/** The data itself is the obstacle; trying again cannot help. */
class CannotPrint extends Error {
  constructor(readonly code: ErrorCode | typeof DATA_REMOVED) {
    super(code);
  }
}

/** A diet note as it went into a document. */
interface UsedNote {
  guestId: string;
  text: string;
}

/**
 * Whether every note in the document still stands. The notes are held until the transaction
 * ends, so a withdrawal arriving now waits, and then finds the file's row.
 */
async function notesStand(tx: Tx, weddingId: string, used: readonly UsedNote[]): Promise<boolean> {
  await lockWedding(tx, weddingId);
  if (used.length === 0) return true;
  const rows = await tx.$queryRaw<UsedNote[]>`
    SELECT "guestId", "text" FROM "DietaryNote"
    WHERE "guestId" IN (${Prisma.join(used.map((note) => note.guestId))}) AND "text" IS NOT NULL
    FOR SHARE`;
  const held = new Map(rows.map((row) => [row.guestId, row.text]));
  return used.every((note) => held.get(note.guestId) === note.text);
}

function tooLargeToDraw(hall: HallSnapshot, paper: PaperSize): boolean {
  const sheets = planLayout(planBox(hall), paper).tiles.length;
  const shapes = hall.elements.reduce((sum, e) => sum + 1 + (e.seatCount ?? 0), 0);
  return sheets * shapes > MAX_DRAWN_SHAPES;
}

@Injectable()
export class ExportWorker implements OnModuleInit, OnApplicationShutdown {
  readonly browser = new PdfBrowser();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    private readonly jobs: JobRegistry,
    private readonly cron: CronRegistry,
    private readonly plans: Plans,
    private readonly loader: PrintDataLoader,
  ) {}

  onModuleInit(): void {
    this.jobs.register('pdf', EXPORT_JOB, (data, context) =>
      this.run((data as { exportId: string }).exportId, context),
    );
    this.cron.register('export-cleanup', (now, signal) => this.cleanup(now, signal));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.browser.close();
  }

  private async progress(job: ExportJob, progress: number): Promise<void> {
    await this.db.exportJob.updateMany({
      where: { id: job.id },
      data: { params: { ...(job.params as object), progress } },
    });
  }

  async run(exportId: string, { attempt, signal }: JobContext): Promise<void> {
    const job = await this.db.exportJob.findUnique({ where: { id: exportId } });
    // Deleted with its wedding, or already delivered.
    if (!job?.weddingId || job.status === 'done' || job.status === 'failed') return;
    await this.db.exportJob.update({
      where: { id: job.id },
      data: { status: 'running', startedAt: new Date() },
    });
    try {
      await this.produce(job, signal);
    } catch (error) {
      const final = error instanceof CannotPrint;
      if (!final && attempt < PDF_ATTEMPTS) throw error;
      // Not one that is done: the reply to the commit that said so may be what was lost.
      await this.db.exportJob.updateMany({
        where: { id: job.id, status: { not: 'done' } },
        data: {
          status: 'failed',
          errorCode: final || error instanceof AppError ? error.code : 'internal_error',
          finishedAt: new Date(),
        },
      });
      if (!final) throw error;
    }
  }

  private async produce(job: ExportJob, signal: AbortSignal): Promise<void> {
    const params = job.params as unknown as ExportParams;
    const weddingId = job.weddingId!;
    const kind = job.kind as PrintKind;
    const wedding = await this.db.wedding.findUniqueOrThrow({
      where: { id: weddingId },
      include: { site: { select: { templateKey: true, tokens: true } } },
    });
    const plan = await this.plans.forWedding(weddingId);
    const context: DocumentContext = {
      locale: params.locale,
      strings: printStrings(params.locale),
      theme: printTheme(
        wedding.site?.templateKey ?? 'olive',
        (wedding.site?.tokens ?? {}) as ThemeOverrides,
      ),
      couple: [wedding.partner1Name, wedding.partner2Name],
      watermark: plan.features.watermark ? this.config.brand.name : null,
    };
    const request = {
      weddingId,
      timezone: wedding.timezone,
      locale: params.locale,
      eventId: job.eventId,
      versionId: params.versionId,
      dietary: params.dietary,
    };
    const data: PrintData =
      kind === 'timeline'
        ? { events: [], timeline: await this.loader.timeline(request), qr: null }
        : await this.loader.load(request);
    if (wedding.finderEnabled && (kind === 'table_cards' || kind === 'print_package')) {
      const url = `${this.config.webOrigin}/find/${wedding.finderSlug}`;
      data.qr = await qrSvg(url, context.theme.ink);
    }
    const hall = data.events[0]?.hall;
    if (hall && (kind === 'floor_plan' || kind === 'print_package')) {
      if (tooLargeToDraw(hall, params.paper)) throw new CannotPrint('plan_too_large');
    }
    await this.progress(job, 30);

    const options: PrintOptions = {
      paper: params.paper,
      names: params.names,
      dietary: params.dietary,
      allergyNames: params.allergyNames,
    };
    const csv = kind === 'kitchen_csv';
    let file: Buffer;
    if (csv) {
      const text = kitchenCsv(data, options, context);
      if (text === null) throw new CannotPrint('nothing_to_print');
      file = Buffer.from(text, 'utf8');
    } else {
      const html = composeHtml(kind, data, options, context);
      if (html === null) throw new CannotPrint('nothing_to_print');
      const rendered = await this.browser.render(html, signal);
      if (rendered.overflow > 0) {
        this.logger.warn({ exportId: job.id, count: rendered.overflow }, 'Text did not fit');
      }
      file = rendered.pdf;
    }
    await this.progress(job, 80);
    signal.throwIfAborted();
    const notes = data.events.flatMap((event) =>
      event.guests.flatMap((guest) =>
        guest.dietary ? [{ guestId: guest.id, text: guest.dietary }] : [],
      ),
    );
    await this.store(job, params, file, wedding.timezone, notes, signal);
  }

  /** See infra/stored-files.ts for why the file takes two transactions. */
  private async store(
    job: ExportJob,
    params: ExportParams,
    file: Buffer,
    timezone: string,
    notes: readonly UsedNote[],
    signal: AbortSignal,
  ): Promise<void> {
    const weddingId = job.weddingId!;
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() +
        (job.containsSensitive ? LIMITS.exportExpiryHours * 3_600_000 : KEEP_DAYS * DAY_MS),
    );
    const extension = job.kind === 'kitchen_csv' ? 'csv' : 'pdf';
    const mimeType = extension === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf';
    const mark = job.containsSensitive
      ? `-sensitive-delete-after-${todayIn(timezone, expiresAt)}`
      : '';
    const name = `${job.kind.replaceAll('_', '-')}-${todayIn(timezone, now)}${mark}.${extension}`;
    // A key per attempt: a try that was given up on cannot write over the one that counts.
    const attempt = randomUUID().slice(0, 8);
    const storageKey = `weddings/${weddingId}/exports/${job.id}-${attempt}.${extension}`;

    const assertStands = async (tx: Tx) => {
      if (!job.containsSensitive) await lockWedding(tx, weddingId);
      else if (!(await notesStand(tx, weddingId, notes))) throw new CannotPrint(DATA_REMOVED);
    };
    const row = await transact(this.db, async (tx) => {
      await assertStands(tx);
      // Deleted while it rendered: there is nobody to make the file for.
      if ((await tx.exportJob.count({ where: { id: job.id } })) === 0) return null;
      return tx.storedFile.create({
        data: {
          weddingId,
          purpose: 'export',
          storageKey,
          mimeType,
          sizeBytes: file.length,
          originalName: name,
          containsSensitive: job.containsSensitive,
          ...pendingUpload(),
        },
      });
    });
    if (!row) return;
    await upload(this.db, this.storage, this.logger, row, () =>
      this.storage.put(storageKey, file, mimeType, signal),
    );
    let recorded = false;
    try {
      recorded = await transact(this.db, async (tx) => {
        await assertStands(tx);
        const open = { id: job.id, status: { not: 'done' as const } };
        if ((await tx.exportJob.count({ where: open })) === 0) return false;
        if (!(await activateUpload(tx, row.id, expiresAt))) throw new CannotPrint(DATA_REMOVED);
        await tx.exportJob.update({
          where: { id: job.id },
          data: {
            status: 'done',
            fileId: row.id,
            finishedAt: now,
            expiresAt,
            params: { ...params, progress: 100 },
          },
        });
        return true;
      });
    } finally {
      if (!recorded) await abandonUpload(this.db, this.storage, this.logger, row, true);
    }
  }

  /**
   * Expired files are removed, and jobs that a dead worker left behind are closed. Other
   * uploads carry an expiry only while they are pending or once they were dropped.
   */
  async cleanup(now: Date, signal?: AbortSignal): Promise<void> {
    await sweepStoredFiles(this.db, this.storage, this.logger, now, signal);
    await this.db.exportJob.updateMany({
      where: {
        status: { in: ['queued', 'running'] },
        createdAt: { lt: new Date(now.getTime() - STALE_MS) },
      },
      data: { status: 'failed', errorCode: 'unavailable', finishedAt: now },
    });
  }
}
