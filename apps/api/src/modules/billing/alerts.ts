/** Money problems go to the error reports, where the operator sees them, not only to the log. */
import { Inject, Injectable } from '@nestjs/common';
import type { Db } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { DB, LOGGER, REPORTER } from '../../infra/tokens.js';
import { transact, type Tx } from '../../infra/transaction.js';
import type { ErrorReporter } from '../../providers/sentry.js';

/** Messages carry ids only. */
export type Alert = (message: string) => void;

@Injectable()
export class BillingAlerts {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(REPORTER) private readonly reporter: ErrorReporter,
  ) {}

  readonly raise: Alert = (message) => {
    this.logger.error(message);
    this.reporter.capture(new Error(message));
  };

  /** Reports only what was committed, and once however often the transaction ran. */
  async transaction<T>(work: (tx: Tx, alert: Alert) => Promise<T>): Promise<T> {
    let raised: string[] = [];
    const result = await transact(this.db, (tx) => {
      raised = [];
      return work(tx, (message) => raised.push(message));
    });
    raised.forEach(this.raise);
    return result;
  }
}
