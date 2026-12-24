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

  readonly raise: Alert = (message) => {
    this.logger.error(message);
    this.reporter.capture(new OperatorAlert(message));
  };

  /** Reports and defers only what was committed, once however often the transaction ran. */
  async transaction<T>(work: (tx: Tx, alert: Alert, defer: Defer) => Promise<T>): Promise<T> {
    let raised: string[] = [];
    let deferred: Parameters<Defer>[] = [];
    const result = await transact(this.db, (tx) => {
      raised = [];
      deferred = [];
      return work(
        tx,
        (message) => raised.push(message),
        (...job) => deferred.push(job),
      );
    });
    raised.forEach(this.raise);
    for (const [job, onFailure] of deferred) {
      try {
        await job();
      } catch (error) {
        this.logger.error({ err: error }, onFailure);
        this.raise(onFailure);
      }
    }
    return result;
  }
}
