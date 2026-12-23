import { Inject, Injectable } from '@nestjs/common';
import type { Logger } from '../common/logger.js';
import type { ErrorReporter } from '../providers/sentry.js';
import { LOGGER, REPORTER } from './tokens.js';

/**
 * A periodic scan. It runs every 15 minutes and decides by itself, in wedding time, what is
 * due; NotificationLease makes repeated runs harmless.
 */
export type CronScan = (now: Date, signal?: AbortSignal) => Promise<void>;

@Injectable()
export class CronRegistry {
  private readonly scans = new Map<string, CronScan>();

  constructor(
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(REPORTER) private readonly reporter: ErrorReporter,
  ) {}

  register(name: string, scan: CronScan): void {
    if (this.scans.has(name)) throw new Error(`Duplicate cron scan ${name}`);
    this.scans.set(name, scan);
  }

  /** One failing scan must not stop the others. */
  async runAll(
    now: Date = new Date(),
    signal?: AbortSignal,
  ): Promise<{ ran: string[]; failed: string[] }> {
    const ran: string[] = [];
    const failed: string[] = [];
    for (const [name, scan] of this.scans) {
      // What did not start in time is picked up by the next run.
      if (signal?.aborted) break;
      try {
        await scan(now, signal);
        ran.push(name);
      } catch (error) {
        failed.push(name);
        this.logger.error({ err: error, scan: name }, 'Cron scan failed');
        this.reporter.capture(error);
      }
    }
    return { ran, failed };
  }
}
