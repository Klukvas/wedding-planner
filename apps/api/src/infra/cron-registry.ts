import { Inject, Injectable } from '@nestjs/common';
import type { Logger } from '../common/logger.js';
import type { ErrorReporter } from '../providers/sentry.js';
import { unlessAborted } from '../providers/storage/storage.js';
import { LOGGER, REPORTER } from './tokens.js';

/**
 * A periodic scan. It runs every 15 minutes and decides by itself, in wedding time, what is
 * due; NotificationLease makes repeated runs harmless.
 */
export type CronScan = (now: Date, signal?: AbortSignal) => Promise<void>;

/** A scan still going after this no longer holds up the others; it is left to finish. */
const SCAN_WAIT_MS = 30_000;

@Injectable()
export class CronRegistry {
  private readonly scans = new Map<string, CronScan>();
  private readonly running = new Set<string>();

  constructor(
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(REPORTER) private readonly reporter: ErrorReporter,
  ) {}

  register(name: string, scan: CronScan): void {
    if (this.scans.has(name)) throw new Error(`Duplicate cron scan ${name}`);
    this.scans.set(name, scan);
  }

  /** One failing or hung scan must not stop the others. */
  async runAll(
    now: Date = new Date(),
    signal?: AbortSignal,
    waitMs = SCAN_WAIT_MS,
  ): Promise<{ ran: string[]; failed: string[] }> {
    const ran: string[] = [];
    const failed: string[] = [];
    for (const [name, scan] of this.scans) {
      // What did not start in time is picked up by the next run.
      if (signal?.aborted) break;
      // Left running by an earlier run: two of one scan must not work side by side.
      if (this.running.has(name)) continue;
      this.running.add(name);
      const work = (async () => scan(now, signal))().finally(() => this.running.delete(name));
      const limit = AbortSignal.timeout(waitMs);
      try {
        await unlessAborted(work, signal ? AbortSignal.any([signal, limit]) : limit);
        ran.push(name);
      } catch (error) {
        failed.push(name);
        this.failure(name, error);
        // Whatever it ends with after it stopped being waited for is still worth knowing.
        if (this.running.has(name)) void work.catch((late: unknown) => this.failure(name, late));
      }
    }
    return { ran, failed };
  }

  private failure(scan: string, error: unknown): void {
    this.logger.error({ err: error, scan }, 'Cron scan failed');
    this.reporter.capture(error);
  }
}
