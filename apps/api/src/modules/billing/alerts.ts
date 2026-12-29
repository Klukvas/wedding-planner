/** Money problems go to the error reports, where the operator sees them, not only to the log. */
import { Inject, Injectable } from '@nestjs/common';
import type { Db } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { DB, LOGGER, REPORTER } from '../../infra/tokens.js';
import { transact, type Tx } from '../../infra/transaction.js';
import { OperatorAlert, type ErrorReporter } from '../../providers/sentry.js';

/** Messages carry ids only. */
export type Alert = (message: string) => void;
/** Work for after the commit, such as a call to the provider; a failure raises `onFailure`. */
export type Defer = (work: () => Promise<unknown>, onFailure: string) => void;

@Injectable()
export class BillingAlerts {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(REPORTER) private readonly reporter: ErrorReporter,
  ) {}

  readonly raise: Alert = (message) => this.report(message);

  /**
   * `raisedAt`: stack taken where the alert was raised. Alerts from a transaction leave after the
   * commit, and the report cap tells alerts apart by that place, never by their text.
   */
  private report(message: string, raisedAt?: string): void {
    this.logger.error(message);
    this.reporter.capture(new OperatorAlert(message, raisedAt));
  }

  /** Reports and defers only what was committed, once however often the transaction ran. */
  async transaction<T>(work: (tx: Tx, alert: Alert, defer: Defer) => Promise<T>): Promise<T> {
    let raised: [message: string, raisedAt?: string][] = [];
    let deferred: [...Parameters<Defer>, raisedAt?: string][] = [];
    const result = await transact(this.db, (tx) => {
      raised = [];
      deferred = [];
      return work(
        tx,
        (message) => raised.push([message, new Error().stack]),
        (job, onFailure) => deferred.push([job, onFailure, new Error().stack]),
      );
    });
    for (const [message, raisedAt] of raised) this.report(message, raisedAt);
    for (const [job, onFailure, raisedAt] of deferred) {
      try {
        await job();
      } catch (error) {
        this.logger.error({ err: error }, onFailure);
        this.report(onFailure, raisedAt);
      }
    }
    return result;
  }
}
