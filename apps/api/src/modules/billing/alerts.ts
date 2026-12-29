/** Money problems go to the error reports, where the operator sees them, not only to the log. */
import { Inject, Injectable } from '@nestjs/common';
import type { Db } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { NotificationLease } from '../../infra/notification-lease.js';
import { DB, LOGGER, REPORTER } from '../../infra/tokens.js';
import { transact, type Tx } from '../../infra/transaction.js';
import { PAYMENTS, type PaymentProvider } from '../../providers/payments/payments.js';
import { OperatorAlert, type ErrorReporter } from '../../providers/sentry.js';

/** A key shares one report between webhook recovery and reconciliation. */
export type Alert = (message: string, key?: string) => void;
/** Work for after the commit, such as a call to the provider; a failure raises `onFailure`. */
export type Defer = (work: () => Promise<unknown>, onFailure: string, key?: string) => void;

@Injectable()
export class BillingAlerts {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(REPORTER) private readonly reporter: ErrorReporter,
    @Inject(PAYMENTS) private readonly provider: Pick<PaymentProvider, 'name'>,
    private readonly lease: NotificationLease,
  ) {}

  readonly raise = (message: string) => this.report(message);

  logFailure(error: unknown, message: string): void {
    this.logger.error({ err: error }, message);
  }

  tell(key: string | undefined, message: string, raisedAt = new Error().stack) {
    if (!key) return this.report(message, raisedAt);
    return this.lease.runOnce(
      { key: `billing-refund:${this.provider.name}:${key}`, kind: 'billing_refund' },
      async () => this.report(message, raisedAt),
    );
  }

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
    let raised: [...Parameters<Alert>, raisedAt?: string][] = [];
    let deferred: [...Parameters<Defer>, raisedAt?: string][] = [];
    const result = await transact(this.db, (tx) => {
      raised = [];
      deferred = [];
      return work(
        tx,
        (message, key) => raised.push([message, key, new Error().stack]),
        (job, onFailure, key) => deferred.push([job, onFailure, key, new Error().stack]),
      );
    });
    for (const [message, key, raisedAt] of raised) await this.tell(key, message, raisedAt);
    for (const [job, onFailure, key, raisedAt] of deferred) {
      try {
        await job();
      } catch (error) {
        this.logger.error({ err: error }, onFailure);
        await this.tell(key, onFailure, raisedAt);
      }
    }
    return result;
  }
}
