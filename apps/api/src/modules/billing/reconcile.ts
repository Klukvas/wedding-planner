/**
 * Once a day the provider is asked what it knows, and lost or wrong webhooks are made up for:
 * completed checkouts, subscription states, refunds and disputes. For the state of a
 * subscription the answer outranks what events said. Both providers are read the same way.
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { SUBSCRIPTION_STATUSES } from '@wp/core/entitlements';
import type { Db, Payment } from '@wp/db';
import type { Redis } from 'ioredis';
import type { Logger } from '../../common/logger.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { NotificationLease } from '../../infra/notification-lease.js';
import { DB, LOGGER, REDIS } from '../../infra/tokens.js';
import { readCharges } from '../../providers/payments/charges.js';
import {
  PAYMENTS,
  requireSales,
  type PaymentProvider,
  type ReversalStatus,
} from '../../providers/payments/payments.js';
import { BillingAlerts } from './alerts.js';
import { PaymentEffects } from './effects.js';
import { checkoutObject, providerReference, subscriptionObject } from './objects.js';
import { SubscriptionRefunds } from './subscription-refunds.js';

/** A checkout nobody finished for this long is given up. */
const PENDING_DAYS = 7;
/** A replaced or abandoned page is asked about this long: its provider page may still be open. */
const RECHECK_DAYS = 30;
/** Event contents are only for looking into problems; the ids in them are not kept longer. */
const PAYLOAD_DAYS = 90;
const CHARGE_DAYS = 90;
const MISSING_CHARGES_PER_RUN = 200;
const DAY_MS = 86_400_000;

@Injectable()
export class Reconciliation implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(PAYMENTS) private readonly provider: PaymentProvider,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly effects: PaymentEffects,
    private readonly refunds: SubscriptionRefunds,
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
        ['charges', () => this.missingCharges(new Date(now.getTime() - CHARGE_DAYS * DAY_MS))],
        ['alerts', () => this.reversalAlerts(now)],
        ['refunded', () => this.reversals('refunded')],
        ['partialRefund', () => this.reversals('partialRefund')],
        ['chargeback', () => this.reversals('chargeback')],
        ['refunds', () => this.refunds.daily(this.effects, now)],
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
  private async each<T>(items: readonly T[], work: (item: T) => Promise<unknown>): Promise<void> {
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
      if (!parsed.success)
        return this.alerts.tell(
          'subscription-unreadable',
          'Unreadable subscription in reconciliation',
        );
      const status = SUBSCRIPTION_STATUSES.find((s) => s === parsed.data.status);
      if (!status)
        return this.alerts.tell(
          `subscription-status:${parsed.data.id}`,
          `Unknown status for subscription ${parsed.data.id}`,
        );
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

  /** A listed refund can omit its order, leaving only the transaction id to match. */
  private async missingCharges(since: Date): Promise<void> {
    // New purchases join behind those waiting. A row can leave the queue between runs,
    // so resume by its stable position rather than by the number of rows already tried.
    const key = `billing:missing-charges:${this.provider.name}`;
    const page = (cursor?: string | null) =>
      this.db.payment.findMany({
        where: {
          provider: this.provider.name,
          providerCheckoutId: { not: null },
          OR: [
            { providerPaymentId: { not: null }, providerTransactionId: null },
            { providerPaymentId: null, status: { in: ['paid', 'held', 'disputed', 'refunded'] } },
          ],
          createdAt: { gte: since },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        cursor: cursor ? { id: cursor } : undefined,
        // The cursor can still be eligible. Look past it and the batch to detect the end.
        take: MISSING_CHARGES_PER_RUN + 2,
      });
    const cursor = await this.redis.get(key);
    let payments = await page(cursor);
    if (payments[0]?.id === cursor) payments.shift();
    if (cursor && !payments.length) payments = await page();
    const batch = payments.slice(0, MISSING_CHARGES_PER_RUN);
    await this.each(batch, (payment) => this.effects.recoverCharge(payment));
    if (payments.length > batch.length)
      await this.redis.set(key, batch.at(-1)!.id, 'EX', (CHARGE_DAYS * DAY_MS) / 1000);
    else if (cursor) await this.redis.del(key);
  }

  /** A crash can leave a committed reversal without a notification lease. */
  private async reversalAlerts(now: Date) {
    const recent = await this.db.payment.findMany({
      where: {
        provider: this.provider.name,
        studioId: { not: null },
        OR: [{ refundDue: null }, { refundDue: 'duplicate' }],
        status: { in: ['refunded', 'disputed'] },
        updatedAt: { gte: new Date(now.getTime() - RECHECK_DAYS * DAY_MS) },
      },
      select: { id: true, status: true },
    });
    await this.each(recent, async ({ id, status }) => {
      if (status === 'disputed')
        await this.alerts.tell(
          `disputed:${id}`,
          `A subscription charge was disputed: payment ${id}`,
        );
      else
        await this.alerts.tell(
          `refunded:${id}`,
          `A subscription charge was refunded: payment ${id}`,
        );
    });
  }

  private async reversals(status: ReversalStatus) {
    const provider = this.provider.name;
    const rows = await readCharges(this.provider, { status });
    await this.each(rows, async (row) => {
      const providerTransactionId = row.id;
      let payment = await this.db.payment.findUnique({
        where: { provider_providerTransactionId: { provider, providerTransactionId } },
      });
      // The early fill is bounded. A listed reversal must also reach orders outside that batch.
      const order = providerReference.safeParse(row.order).data;
      if (!payment && order)
        payment = await this.db.payment.findFirst({
          where: { provider, providerPaymentId: order, providerTransactionId: null },
        });
      // A legacy refund still needs its purchase id before the subscription can end.
      if (payment?.status === 'refunded' && !payment.providerTransactionId)
        await this.effects.recoverCharge(payment);
      else if (payment) await this.effects.checkCharge(payment, row);
    });
  }
}
