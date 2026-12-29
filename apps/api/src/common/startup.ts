import * as Sentry from '@sentry/node';
import type { Logger } from './logger.js';

const FLUSH_MS = 2_000;

/**
 * Runs the start of the API or the worker. A failure is logged through our logger (Node would
 * print the raw error, message and all), reported if Sentry has started, and ends the process
 * with code 1: open Redis and database connections would otherwise keep it up, serving nothing.
 * Before Sentry starts the capture and the flush do nothing, so the log line and the code remain.
 */
export async function runStart(logger: Logger, start: () => Promise<void>): Promise<void> {
  try {
    await start();
  } catch (error) {
    try {
      logger.fatal({ err: error }, 'Start failed');
      Sentry.captureException(error);
      await Sentry.flush(FLUSH_MS);
    } finally {
      process.exit(1);
    }
  }
}
