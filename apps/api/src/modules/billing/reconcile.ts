/**
 * Once a day the provider is asked what it knows, and lost or wrong webhooks are made up for:
 * completed checkouts, subscription states, refunds and disputes. For the state of a
 * subscription the answer outranks what events said. Both providers are read the same way.
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { SUBSCRIPTION_STATUSES } from '@wp/core/entitlements';
import type { Db, Payment } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { NotificationLease } from '../../infra/notification-lease.js';
import { DB, LOGGER } from '../../infra/tokens.js';
import { PAYMENTS, requireSales, type PaymentProvider } from '../../providers/payments/payments.js';
import { BillingAlerts } from './alerts.js';
import { PaymentEffects } from './effects.js';
import {
  checkoutObject,
  reversalObject,
  subscriptionObject,
  transactionObject,
} from './objects.js';

/** A checkout nobody finished for this long is given up. */
const PENDING_DAYS = 7;
/** A replaced or abandoned page is asked about this long: its provider page may still be open. */
const RECHECK_DAYS = 30;
/** Event contents are only for looking into problems; the ids in them are not kept longer. */
const PAYLOAD_DAYS = 90;
const TRANSACTIONS_READ = 1000;
const DAY_MS = 86_400_000;

@Injectable()
export class Reconciliation implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENTS) private readonly provider: PaymentProvider,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly effects: PaymentEffects,
    private readonly alerts: BillingAlerts,
    private readonly lease: NotificationLease,
    private readonly cron: CronRegistry,
  ) {}

  onModuleInit(): void {
    this.cron.register('billing-reconcile', async (now) => {
      const day = now.toISOString().slice(0, 10);
      await this.lease.runOnce(
        { key: `billing-reconcile:${day}`, kind: 'billing_reconcile' },
        () => this.run(now),
        600,
      );
    });
  }

  /**
   * One failing stage does not keep the others from running. The run still fails at the end,
   * naming the stages, so the cron scan reports it and the released lease lets the next tick
   * try again; every stage is safe to repeat.
   */
  async run(now: Date): Promise<void> {
    const stages: [string, () => Promise<void>][] = [['payloads', () => this.forgetPayloads(now)]];
    if (this.provider.name !== 'off') {
      stages.push(
        ['checkouts', () => this.checkouts(now)],
        ['subscriptions', () => this.subscriptions()],
        ['reversals', () => this.reversals()],
      );
    }
    const failed: string[] = [];
    for (const [stage, work] of stages) {
      try {
        await work();
      } catch (error) {
        this.logger.error({ err: error, stage }, 'Reconciliation stage failed');
        failed.push(stage);
      }
    }
    if (failed.length > 0) {
      throw new Error(`Reconciliation stages failed: ${failed.join(', ')}`);
    }
  }

  /**
   * Accepts a held payment. A subscription it paid for takes the provider's state at once, or
   * with the next daily run if the provider does not answer now.
   */
  async accept(reference: string): Promise<{ payment: Payment; started: boolean }> {
    requireSales(this.provider.name);
    const payment = await this.alerts.transaction((tx) => this.effects.accept(reference, tx));
    if (!payment.studioId) return { payment, started: true };
    try {
      await this.subscriptions();
    } catch (error) {
      this.logger.error({ err: error }, 'The accepted subscription could not be read');
      return { payment, started: false };
    }
    const waiting = await this.db.studioSubscription.count({
      where: { purchaseRequestId: payment.requestId, paymentHeld: true },
    });
    return { payment, started: waiting === 0 };
  }

  /** One bad record must not keep the others from being checked. */
  private async each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
    for (const item of items) {
      try {
        await work(item);
      } catch (error) {
        this.logger.error({ err: error }, 'Reconciliation of one record failed');
      }
    }
  }

  private async forgetPayloads(now: Date): Promise<void> {
    const before = new Date(now.getTime() - PAYLOAD_DAYS * DAY_MS);
    await this.db.$executeRaw`
      UPDATE "WebhookEvent" SET "payload" = '{}'::jsonb
      WHERE "receivedAt" < ${before} AND "payload" <> '{}'::jsonb`;
  }

  private async checkouts(now: Date): Promise<void> {
    const recent = new Date(now.getTime() - RECHECK_DAYS * DAY_MS);
    const open = await this.db.payment.findMany({
      where: {
        provider: this.provider.name,
        OR: [
          { status: 'pending' },
          { status: 'failed', providerCheckoutId: { not: null }, createdAt: { gt: recent } },
          { status: 'held', refundDue: 'unverified', createdAt: { gt: recent } },
        ],
      },
      select: { id: true, providerCheckoutId: true, createdAt: true },
    });
    await this.each(open, async (payment) => {
      const read = new Date();
      const raw = payment.providerCheckoutId
        ? await this.provider.getCheckout(payment.providerCheckoutId)
        : null;
      const checkout = raw ? checkoutObject.safeParse(raw) : null;
      if (checkout?.success && checkout.data.status === 'completed') {
        await this.alerts.transaction((tx, alert, defer) =>
          this.effects.checkoutCompleted(checkout.data, read, tx, alert, defer),
        );
      } else if (now.getTime() - payment.createdAt.getTime() > PENDING_DAYS * DAY_MS) {
        // Should it still be paid later, the webhook revives it.
        await this.db.payment.updateMany({
          where: { id: payment.id, status: 'pending' },
          data: { status: 'failed' },
        });
      }
    });
  }

  private async subscriptions(): Promise<void> {
    // The answer is true as of the request, so later webhooks still count.
    const read = new Date();
    const list = await this.provider.listSubscriptions();
    await this.each(list, async (raw) => {
      const parsed = subscriptionObject.safeParse(raw);
      if (!parsed.success) return;
      const status = SUBSCRIPTION_STATUSES.find((s) => s === parsed.data.status);
      if (!status) return;
      await this.alerts.transaction(async (tx, alert, defer) => {
        await this.effects.subscriptionChanged(parsed.data, status, read, tx, alert, defer, {
          authoritative: true,
        });
        await tx.studioSubscription.updateMany({
          where: { provider: this.provider.name, providerSubscriptionId: parsed.data.id },
          data: { reconciledAt: read },
        });
      });
    });
  }

  /**
   * Refunds and disputes whose webhook was lost. A partial refund only records its sum; the
   * same answer read again changes nothing. A transaction whose order is no purchase's own,
   * such as a renewal, is left alone: a subscription follows its own state.
   */
  private async reversals(): Promise<void> {
    const list = await this.provider.listTransactions(TRANSACTIONS_READ);
    await this.each(list, async (raw) => {
      const parsed = transactionObject.safeParse(raw);
      if (!parsed.success) return;
      const { status, order } = parsed.data;
      const kind =
        status === 'refunded' || status === 'partialRefund'
          ? 'refund'
          : status === 'chargedBack' || status === 'chargeback'
            ? 'dispute'
            : null;
      if (!kind || !order) return;
      const applies = await this.db.payment.findFirst({
        where: {
          provider: this.provider.name,
          providerPaymentId: order,
          status: kind === 'refund' ? { not: 'refunded' } : { in: ['paid', 'held'] },
        },
      });
      if (!applies) return;
      const reversal = reversalObject.parse({ transaction: parsed.data, order });
      await this.alerts.transaction((tx, alert, defer) =>
        this.effects.reversed(reversal, kind, tx, alert, defer),
      );
    });
  }
}
