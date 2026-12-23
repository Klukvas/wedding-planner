/**
 * What provider events do to our data. Every effect runs inside the transaction that records the
 * event, takes the owner's lock first, and is harmless when repeated or delivered out of order.
 * Nothing here calls the provider.
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { BillingInterval, PlanKey, PriceCurrency } from '@wp/config/plans';
import { SUBSCRIPTION_STATUSES, type SubscriptionStatus } from '@wp/core/entitlements';
import type { Payment, Prisma } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { LOGGER } from '../../infra/tokens.js';
import { lockWedding, type Tx } from '../../infra/transaction.js';
import { parseFakeProductId } from '../../providers/payments/fake.js';
import {
  PAYMENTS,
  type PaymentProvider,
  type ProviderEvent,
} from '../../providers/payments/payments.js';
import {
  checkoutObject,
  reversalObject,
  subscriptionObject,
  type CheckoutObject,
  type ReversalObject,
  type SubscriptionObject,
} from './objects.js';
import { PaymentWebhooks } from './payment-webhooks.js';

interface Product {
  planKey: PlanKey;
  currency: PriceCurrency;
  interval: BillingInterval;
}

const ENDED: readonly SubscriptionStatus[] = ['canceled', 'expired'];
/** While a renewal is failing, a period the provider already rolled over must not count. */
const UNPAID: readonly SubscriptionStatus[] = ['past_due', 'unpaid'];

const statusOf = (value: string | undefined): SubscriptionStatus | undefined =>
  SUBSCRIPTION_STATUSES.find((status) => status === value);

export const lockStudioRow = async (tx: Tx, studioId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 FROM "Studio" WHERE "id" = ${studioId} FOR UPDATE`;
};

@Injectable()
export class PaymentEffects implements OnModuleInit {
  constructor(
    private readonly webhooks: PaymentWebhooks,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
    @Inject(PAYMENTS) private readonly provider: PaymentProvider,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  onModuleInit(): void {
    this.webhooks.register((event, tx) => this.apply(event, tx));
  }

  async apply(event: ProviderEvent, tx: Tx): Promise<void> {
    const { type, occurredAt, object } = event;
    if (type === 'checkout.completed') {
      const checkout = checkoutObject.safeParse(object);
      if (checkout.success) await this.checkoutCompleted(checkout.data, occurredAt, tx);
      else this.unreadable(event);
    } else if (type === 'refund.created' || type === 'dispute.created') {
      const reversal = reversalObject.safeParse(object);
      if (!reversal.success) this.unreadable(event);
      else await this.reversed(reversal.data, type === 'refund.created' ? 'refund' : 'dispute', tx);
    } else if (type.startsWith('subscription.')) {
      const subscription = subscriptionObject.safeParse(object);
      if (!subscription.success) return this.unreadable(event);
      const name = type.slice('subscription.'.length);
      // "paid" and "update" describe the subscription as it now is.
      const status =
        name === 'paid' ? 'active' : (statusOf(name) ?? statusOf(subscription.data.status));
      if (status) await this.subscriptionChanged(subscription.data, status, occurredAt, tx);
    }
  }

  private unreadable(event: ProviderEvent): void {
    this.logger.error({ eventId: event.id, eventType: event.type }, 'Unreadable payment event');
  }

  private async product(productId: string | undefined, tx: Tx): Promise<Product | null> {
    if (!productId) return null;
    const price = await tx.planPrice.findFirst({ where: { providerProductId: productId } });
    if (price) {
      const { planKey, currency, interval } = price;
      return { planKey: planKey as PlanKey, currency, interval };
    }
    return this.provider.name === 'fake' ? parseFakeProductId(productId) : null;
  }

  private async lockOwner(payment: Payment, tx: Tx): Promise<Payment | null> {
    if (payment.weddingId) await lockWedding(tx, payment.weddingId);
    if (payment.studioId) await lockStudioRow(tx, payment.studioId);
    // Read again: it may have changed while we waited.
    return tx.payment.findUnique({ where: { id: payment.id } });
  }

  async checkoutCompleted(checkout: CheckoutObject, at: Date, tx: Tx): Promise<void> {
    const provider = this.provider.name;
    const requestId = checkout.request_id ?? checkout.metadata.requestId;
    const found = await tx.payment.findFirst({
      where: {
        provider,
        OR: [{ providerCheckoutId: checkout.id }, ...(requestId ? [{ requestId }] : [])],
      },
    });
    if (!found) {
      this.logger.error({ checkoutId: checkout.id }, 'Completed checkout without a purchase');
      return;
    }
    if (
      checkout.product &&
      found.providerProductId &&
      checkout.product !== found.providerProductId
    ) {
      this.logger.error({ paymentId: found.id }, 'Paid product differs from the ordered one');
      return;
    }
    const payment = await this.lockOwner(found, tx);
    if (!payment) return;

    const first = payment.status === 'pending' || payment.status === 'failed';
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        // A refund or dispute that overtook this event stays in force.
        ...(first ? { status: 'paid', paidAt: at } : {}),
        providerCheckoutId: checkout.id,
        providerPaymentId: checkout.order ?? payment.providerPaymentId,
      },
    });
    if (first) {
      await this.record(payment, 'billing.paid', tx);
      if (payment.weddingId && payment.interval === 'once') {
        const paid = await tx.payment.count({
          where: { weddingId: payment.weddingId, status: 'paid', planKey: payment.planKey },
        });
        if (paid > 1) {
          this.logger.error({ paymentId: payment.id }, 'Wedding paid twice: refund one payment');
        }
      }
    }
    // A resent copy carries a new time and must not overwrite newer subscription states.
    if (first && checkout.subscription && payment.studioId) {
      const sub = checkout.subscription;
      const metadata = { requestId: payment.requestId, studioId: payment.studioId };
      await this.subscriptionChanged(
        { ...sub, metadata },
        statusOf(sub.status) ?? 'active',
        at,
        tx,
      );
    }
  }

  /**
   * The only writer of StudioSubscription. An event older than the last one applied is ignored;
   * the studio's cover of its weddings is recorded before and after the change.
   */
  async subscriptionChanged(
    incoming: SubscriptionObject,
    status: SubscriptionStatus,
    at: Date,
    tx: Tx,
  ): Promise<void> {
    const provider = this.provider.name;
    const id = {
      provider_providerSubscriptionId: { provider, providerSubscriptionId: incoming.id },
    };
    const known = await tx.studioSubscription.findUnique({ where: id });
    const purchase = incoming.metadata.requestId
      ? await tx.payment.findUnique({ where: { requestId: incoming.metadata.requestId } })
      : null;
    const studioId = known?.studioId ?? purchase?.studioId ?? incoming.metadata.studioId;
    if (!studioId || !(await tx.studio.findUnique({ where: { id: studioId } }))) {
      this.logger.warn({ subscriptionId: incoming.id }, 'Subscription without a studio');
      return;
    }
    await lockStudioRow(tx, studioId);
    const current = await tx.studioSubscription.findUnique({ where: id });
    const last = current?.lastProviderEventAt?.getTime();
    if (last !== undefined) {
      if (at.getTime() < last) return;
      // Two events of one instant: the ending one wins.
      if (at.getTime() === last && ENDED.includes(current!.status) && !ENDED.includes(status)) {
        return;
      }
    }
    // Cancelled is final: a resent older event must not bring the subscription back.
    if (current?.status === 'canceled' && !ENDED.includes(status)) {
      const end = incoming.current_period_end_date?.getTime() ?? 0;
      if (end <= (current.currentPeriodEnd?.getTime() ?? 0)) return;
    }
    const product =
      (await this.product(incoming.product, tx)) ??
      (current && {
        planKey: current.planKey as PlanKey,
        currency: current.currency,
        interval: current.interval,
      }) ??
      (purchase && {
        planKey: purchase.planKey as PlanKey,
        currency: purchase.currency,
        interval: purchase.interval,
      });
    if (!product) {
      this.logger.error({ subscriptionId: incoming.id }, 'Subscription of an unknown product');
      return;
    }

    const now = new Date();
    await this.plans.recordStudioCover(now, studioId, tx);
    const keptEnd = current?.currentPeriodEnd;
    const data = {
      planKey: product.planKey,
      interval: product.interval,
      currency: product.currency,
      status,
      providerCustomerId: incoming.customer ?? current?.providerCustomerId ?? null,
      currentPeriodStart: incoming.current_period_start_date ?? current?.currentPeriodStart ?? null,
      currentPeriodEnd:
        UNPAID.includes(status) && keptEnd
          ? keptEnd
          : (incoming.current_period_end_date ?? keptEnd ?? null),
      canceledAt:
        status === 'canceled' || status === 'scheduled_cancel'
          ? (incoming.canceled_at ?? current?.canceledAt ?? at)
          : null,
      lastProviderEventAt: at,
    };
    await tx.studioSubscription.upsert({
      where: id,
      create: { ...data, studioId, provider, providerSubscriptionId: incoming.id },
      update: data,
    });
    await this.plans.recordStudioCover(now, studioId, tx);
    if (current?.status !== status || current.planKey !== product.planKey) {
      await this.activity.record(
        {
          studioId,
          actor: { type: 'system' },
          action: 'billing.subscription_changed',
          entityType: 'studio',
          entityId: studioId,
          meta: { status, planKey: product.planKey },
        },
        tx,
      );
    }
  }

  private async reversalTarget(reversal: ReversalObject, tx: Tx): Promise<Payment | null> {
    const requestId =
      reversal.checkout?.request_id ??
      reversal.checkout?.metadata.requestId ??
      reversal.metadata.requestId;
    const order = reversal.order ?? reversal.transaction?.order;
    const ways: Prisma.PaymentWhereInput[] = [
      ...(reversal.checkout ? [{ providerCheckoutId: reversal.checkout.id }] : []),
      ...(order ? [{ providerPaymentId: order }] : []),
      ...(requestId ? [{ requestId }] : []),
    ];
    if (ways.length === 0) return null;
    return tx.payment.findFirst({ where: { provider: this.provider.name, OR: ways } });
  }

  /**
   * A full refund or a dispute takes the purchase away: the Full plan goes, data over the free
   * limits stays readable. A subscription follows its own events, not the refund of a charge.
   */
  async reversed(reversal: ReversalObject, kind: 'refund' | 'dispute', tx: Tx): Promise<void> {
    const found = await this.reversalTarget(reversal, tx);
    if (!found) {
      // Renewal charges have no purchase row of their own.
      this.logger.warn({ kind }, 'Reversal matches no purchase');
      return;
    }
    const payment = await this.lockOwner(found, tx);
    if (!payment) return;
    if (kind === 'refund') {
      const money = reversal.transaction;
      const refunded = money?.refunded_amount || reversal.refund_amount;
      const paid = money?.amount_paid ?? money?.amount;
      const partial =
        money?.status !== 'refunded' &&
        refunded !== undefined &&
        paid !== undefined &&
        refunded < paid;
      if (partial) {
        await this.record(payment, 'billing.partially_refunded', tx);
        return;
      }
    }
    if (payment.status === 'refunded') return;
    await tx.payment.update({
      where: { id: payment.id },
      data:
        kind === 'refund' ? { status: 'refunded', refundedAt: new Date() } : { status: 'disputed' },
    });
    await this.record(payment, kind === 'refund' ? 'billing.refunded' : 'billing.disputed', tx);
  }

  private record(payment: Payment, action: string, tx: Tx): Promise<void> {
    return this.activity.record(
      {
        weddingId: payment.weddingId ?? undefined,
        studioId: payment.studioId ?? undefined,
        actor: { type: 'system' },
        action,
        entityType: 'payment',
        entityId: payment.id,
      },
      tx,
    );
  }
}
