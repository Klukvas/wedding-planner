/**
 * What provider events do to our data. Every effect runs inside the transaction that records the
 * event, takes the owner's lock first, and is harmless when repeated or delivered out of order.
 * The provider is only ever called after the commit.
 *
 * The money rule: a buyer who paid what the page asked for gets what they bought. The order has
 * to be for the product and currency ordered, carry no discount and have charged in total at
 * least the ordered or today's price, whichever is lower. Tax comes on top or is inside, so
 * only the total counts; a buyer exempt from tax inside the price pays less, and is accepted
 * when the order says no tax was taken. One minor unit is left to rounding. Anything else is
 * kept as `held` and reported, for the operator to accept or refund.
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { BillingInterval, PlanKey, PriceCurrency } from '@wp/config/plans';
import type { RefundReason } from '@wp/core/contracts/billing';
import {
  isSubscriptionActive,
  SUBSCRIPTION_STATUSES,
  type SubscriptionStatus,
} from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import type { Db, Payment, Prisma, StudioSubscription } from '@wp/db';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import type { Tx } from '../../infra/transaction.js';
import { parseFakeProductId } from '../../providers/payments/fake.js';
import {
  PAYMENTS,
  requireSales,
  type PaymentProvider,
  type ProviderEvent,
} from '../../providers/payments/payments.js';
import type { Alert, Defer } from './alerts.js';
import {
  checkoutObject,
  reversalObject,
  subscriptionObject,
  type CheckoutObject,
  type OrderObject,
  type ReversalObject,
  type SubscriptionObject,
} from './objects.js';
import { PaymentWebhooks } from './payment-webhooks.js';
import { chargeOf, judgeRefund, refundShare } from './refund-rule.js';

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

const ROUNDING_MINOR = 1;
/** The highest VAT rate in the EU: the most an exempt buyer can save on a price with tax in. */
const HIGHEST_TAX = 0.27;
/** Reasons for which a purchase grants nothing. */
const HELD = new Set<string>(['underpaid', 'currency', 'unverified', 'product', 'orphaned']);
/** Charged, or about to be: a cancellation has to reach every one of these. */
export const CANCELLABLE = new Set<SubscriptionStatus>([
  'incomplete',
  'trialing',
  'active',
  'past_due',
  'unpaid',
  'paused',
]);

export const subscriptionIsActive = (sub: StudioSubscription, now = new Date()) =>
  isSubscriptionActive({ ...sub, planKey: sub.planKey as PlanKey }, now);

/** Charging and not running out: buying another one would be paying twice. */
export const isBilled = (sub: StudioSubscription, now = new Date()) =>
  sub.status !== 'scheduled_cancel' &&
  // An `incomplete` one counts only when we know money was taken: a failed first charge does not.
  (sub.paymentHeld ||
    ['past_due', 'unpaid', 'paused'].includes(sub.status) ||
    subscriptionIsActive(sub, now));

/** What is wrong with the money of an order; `exempt` when it is right only without tax. */
function checkMoney(
  currency: PriceCurrency,
  price: number,
  order: OrderObject | undefined,
): RefundReason | 'exempt' | null {
  const charged = order?.amount_paid ?? order?.amount_due ?? order?.amount;
  if (!order?.currency || charged === undefined) return 'unverified';
  if (order.currency.toUpperCase() !== currency) return 'currency';
  if ((order.discount_amount ?? 0) > ROUNDING_MINOR) return 'underpaid';
  if (charged >= price - ROUNDING_MINOR) return null;
  const net = Math.floor(price / (1 + HIGHEST_TAX));
  return order.tax_amount === 0 && charged >= net - ROUNDING_MINOR ? 'exempt' : 'underpaid';
}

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
    @Inject(DB) private readonly db: Db,
  ) {}

  onModuleInit(): void {
    if (this.provider.name === 'off') return;
    this.webhooks.register((event, tx, alert, defer) => this.apply(event, tx, alert, defer));
  }

  async apply(event: ProviderEvent, tx: Tx, alert: Alert, defer: Defer): Promise<void> {
    requireSales(this.provider.name);
    const unreadable = () => alert(`Unreadable payment event ${event.id} (${event.type})`);
    const { type, occurredAt, object } = event;
    if (type === 'checkout.completed') {
      const checkout = checkoutObject.safeParse(object);
      if (checkout.success) {
        await this.checkoutCompleted(checkout.data, occurredAt, tx, alert, defer);
      } else unreadable();
    } else if (type === 'refund.created' || type === 'dispute.created') {
      const reversal = reversalObject.safeParse(object);
      const kind = type === 'refund.created' ? 'refund' : 'dispute';
      if (!reversal.success) unreadable();
      else await this.reversed(reversal.data, kind, tx, alert, defer, { eventId: event.id });
    } else if (type.startsWith('subscription.')) {
      const subscription = subscriptionObject.safeParse(object);
      if (!subscription.success) return unreadable();
      const name = type.slice('subscription.'.length);
      // "paid" and "update" describe the subscription as it now is.
      const status =
        name === 'paid' ? 'active' : (statusOf(name) ?? statusOf(subscription.data.status));
      if (status) {
        await this.subscriptionChanged(subscription.data, status, occurredAt, tx, alert, defer);
      }
    }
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
    // The same locks as lockWedding and lockStudioRow, in the same order, telling whether a row
    // was there to lock: `payment` was read before, and its owner may be gone since.
    let owned = false;
    if (payment.weddingId) {
      const rows = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM "Wedding" WHERE "id" = ${payment.weddingId} FOR NO KEY UPDATE`;
      owned ||= rows.length > 0;
    }
    if (payment.studioId) {
      const rows = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM "Studio" WHERE "id" = ${payment.studioId} FOR UPDATE`;
      owned ||= rows.length > 0;
    }
    // With its owner gone, the payment itself is what two events must not change at once.
    if (!owned) {
      await tx.$queryRaw`SELECT 1 FROM "Payment" WHERE "id" = ${payment.id} FOR UPDATE`;
    }
    // Read again: it may have changed while we waited.
    return tx.payment.findUnique({ where: { id: payment.id } });
  }

  /**
   * A restored backup does not know the purchases made after it. The metadata we gave the
   * checkout says whose it was and what was ordered, so a resent event can put the row back.
   */
  private async rebuild(checkout: CheckoutObject, tx: Tx, alert: Alert): Promise<Payment | null> {
    const { userId, weddingId, studioId, order } = checkout.metadata;
    const requestId = checkout.request_id ?? checkout.metadata.requestId;
    // A product since replaced is unknown to us; the row then waits for the operator.
    const known = await this.product(checkout.product, tx);
    const product =
      known ??
      (order && { planKey: order.planKey, currency: order.currency, interval: order.interval });
    if (!requestId || !product || !(weddingId || studioId)) return null;
    const price = await tx.planPrice.findFirst({ where: product });
    const amountMinor = order?.amountMinor ?? price?.amountMinor;
    if (amountMinor === undefined) return null;
    const exists = async (count: Promise<number>) => (await count) > 0;
    const data = {
      ...product,
      amountMinor,
      requestId,
      provider: this.provider.name,
      providerProductId: known ? checkout.product : null,
      providerCheckoutId: checkout.id,
      // Not pending: a newer page may be open for the same wedding or studio.
      status: 'failed' as const,
      weddingId:
        weddingId && (await exists(tx.wedding.count({ where: { id: weddingId } })))
          ? weddingId
          : null,
      studioId:
        studioId && (await exists(tx.studio.count({ where: { id: studioId } }))) ? studioId : null,
      userId: userId && (await exists(tx.user.count({ where: { id: userId } }))) ? userId : null,
    };
    alert(`Purchase rebuilt from a provider event: request ${requestId}`);
    return tx.payment.create({ data });
  }

  /** Whether the buyer already had what this order bought. */
  private async boughtTwice(
    payment: Payment,
    subscriptionId: string | undefined,
    tx: Tx,
  ): Promise<boolean> {
    const { id, weddingId, studioId, planKey, interval } = payment;
    if (weddingId && interval === 'once') {
      const others = await tx.payment.count({
        where: { id: { not: id }, weddingId, planKey, status: 'paid' },
      });
      return others > 0;
    }
    if (!studioId || !subscriptionId) return false;
    const others = await tx.studioSubscription.findMany({
      where: {
        studioId,
        provider: this.provider.name,
        providerSubscriptionId: { not: subscriptionId },
      },
    });
    // A held one is already waiting for the operator and must not make this one look surplus.
    const billed = others.filter(
      (other) => other.status !== 'incomplete' && !other.paymentHeld && isBilled(other),
    );
    // Of two that arrived together the one judged second is the surplus one: a subscription
    // whose own payment is still to be judged does not count yet.
    const waiting = await tx.payment.count({
      where: {
        requestId: { in: billed.flatMap((other) => other.purchaseRequestId ?? []) },
        status: { in: ['pending', 'failed'] },
      },
    });
    return billed.length > waiting;
  }

  /** The price the money is held against: the ordered one, or today's if it is lower. */
  private async priceFor(payment: Payment, tx: Tx): Promise<number> {
    const { planKey, currency, interval, amountMinor } = payment;
    const today = await tx.planPrice.findFirst({ where: { planKey, currency, interval } });
    return Math.min(amountMinor, today?.amountMinor ?? amountMinor);
  }

  async checkoutCompleted(
    checkout: CheckoutObject,
    at: Date,
    tx: Tx,
    alert: Alert,
    defer: Defer,
  ): Promise<void> {
    requireSales(this.provider.name);
    const provider = this.provider.name;
    const requestId = checkout.request_id ?? checkout.metadata.requestId;
    const found =
      (await tx.payment.findFirst({
        where: {
          provider,
          OR: [{ providerCheckoutId: checkout.id }, ...(requestId ? [{ requestId }] : [])],
        },
      })) ?? (await this.rebuild(checkout, tx, alert));
    if (!found) {
      alert(`Completed checkout without a purchase: ${checkout.id}`);
      return;
    }
    const payment = await this.lockOwner(found, tx);
    if (!payment) return;

    const first = payment.status === 'pending' || payment.status === 'failed';
    // A refund or dispute may arrive first; the money still has to be judged.
    const takenBack = payment.status === 'refunded' || payment.status === 'disputed';
    const unjudged = takenBack && payment.paidAt === null;
    // Judged once; a later event with fuller facts may lift a hold, never add one.
    const money = checkMoney(payment.currency, await this.priceFor(payment, tx), checkout.order);
    const problem =
      !payment.weddingId && !payment.studioId
        ? 'orphaned'
        : checkout.product && checkout.product !== payment.providerProductId
          ? 'product'
          : money === 'exempt'
            ? null
            : money;
    const lifted = payment.status === 'held' && problem === null;
    const judged = first || unjudged || lifted;
    const verdict = !judged
      ? null
      : (problem ??
        ((await this.boughtTwice(payment, checkout.subscriptionId, tx)) ? 'duplicate' : null));
    const held = verdict !== null && HELD.has(verdict);
    const { amount_paid, amount_due, amount, currency } = checkout.order ?? {};
    const charged = amount_paid ?? amount_due ?? amount;

    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: {
        // A refund or dispute that overtook this event stays in force.
        ...(judged ? { refundDue: verdict, paidAt: payment.paidAt ?? at } : {}),
        ...(judged && !unjudged ? { status: held ? 'held' : 'paid' } : {}),
        ...(charged === undefined
          ? {}
          : { paidAmountMinor: charged, paidCurrency: currency?.toUpperCase() ?? null }),
        providerCheckoutId: checkout.id,
        providerPaymentId: checkout.order?.id ?? payment.providerPaymentId,
      },
    });
    if (!judged) return;
    if (first) await this.record(updated, 'billing.paid', tx);
    if (money === 'exempt' && !held) {
      alert(`Payment accepted below the price, no tax was charged: payment ${updated.id}`);
    }
    // Nothing is left to ask for when the money has already gone back.
    if (verdict && !unjudged) {
      alert(
        `Payment needs a refund or a check (${verdict}): payment ${updated.id}, ` +
          `order ${updated.providerPaymentId ?? 'unknown'}`,
      );
    }
    const subscriptionId = checkout.subscriptionId;
    if (!subscriptionId || !updated.studioId) return;
    const own = { provider, providerSubscriptionId: subscriptionId };
    // A resent copy carries a new time and must not overwrite newer subscription states. A
    // subscription sent as its id alone tells nothing of its state: its own events bring that.
    if (checkout.subscription) {
      const sub = checkout.subscription;
      const metadata = {
        ...sub.metadata,
        requestId: updated.requestId,
        studioId: updated.studioId,
      };
      const status = statusOf(sub.status) ?? 'active';
      // The event that lifts a hold may be older than what was heard of the subscription since:
      // then it releases the plan and brings nothing else up to date.
      const row = await tx.studioSubscription.findFirst({ where: own });
      const newer = row?.paymentHeld && row.lastProviderEventAt;
      if (lifted && newer && newer > at) {
        await this.subscriptionChanged({ id: sub.id, metadata }, status, newer, tx, alert, defer);
      } else {
        await this.subscriptionChanged({ ...sub, metadata }, status, at, tx, alert, defer);
      }
    }
    // The subscription's own events may have come first: they are linked here, and a plan
    // they started is taken back.
    await tx.studioSubscription.updateMany({
      where: own,
      data: { purchaseRequestId: updated.requestId },
    });
    if (held && takenBack) {
      await this.close(updated, tx, defer);
    } else if (held) {
      // One that is running out keeps its plan until the period ends: it ends now instead.
      await tx.studioSubscription.updateMany({
        where: { ...own, status: 'scheduled_cancel' },
        data: { status: 'canceled' },
      });
      await tx.studioSubscription.updateMany({
        where: { ...own, status: { notIn: [...ENDED] } },
        data: { status: 'incomplete', paymentHeld: true },
      });
    }
  }

  /**
   * The only writer of StudioSubscription, checkoutCompleted's hold aside. An event older than
   * the last one applied is ignored; the studio's cover of its weddings is recorded before and
   * after the change. `authoritative` is the provider's answer to reconciliation: it may also
   * take back a final state that a wrong event left.
   */
  async subscriptionChanged(
    incoming: SubscriptionObject,
    reported: SubscriptionStatus,
    at: Date,
    tx: Tx,
    alert: Alert,
    defer: Defer,
    { authoritative = false } = {},
  ): Promise<void> {
    requireSales(this.provider.name);
    const provider = this.provider.name;
    const id = {
      provider_providerSubscriptionId: { provider, providerSubscriptionId: incoming.id },
    };
    const known = await tx.studioSubscription.findUnique({ where: id });
    // Our own link first: an event need not carry metadata.
    const requestId = known?.purchaseRequestId ?? incoming.metadata.requestId;
    const purchase = requestId ? await tx.payment.findUnique({ where: { requestId } }) : null;
    const studioId = known?.studioId ?? purchase?.studioId ?? incoming.metadata.studioId;
    if (!studioId || !(await tx.studio.findUnique({ where: { id: studioId } }))) {
      alert(`Subscription without a studio: ${incoming.id}`);
      return;
    }
    await lockStudioRow(tx, studioId);
    // A subscription whose first payment is held grants nothing until that is settled.
    const held = purchase?.refundDue != null && HELD.has(purchase.refundDue);
    const takenBack = held && ['refunded', 'disputed'].includes(purchase.status);
    const stopping = ENDED.includes(reported) || reported === 'scheduled_cancel';
    const status: SubscriptionStatus =
      !held || ENDED.includes(reported)
        ? reported
        : takenBack || stopping
          ? 'canceled'
          : 'incomplete';
    const current = await tx.studioSubscription.findUnique({ where: id });
    const last = current?.lastProviderEventAt?.getTime();
    if (last !== undefined) {
      if (at.getTime() < last) return;
      // Two events of one instant: the ending one wins.
      const tied = at.getTime() === last && !authoritative;
      if (tied && ENDED.includes(current!.status) && !ENDED.includes(status)) return;
    }
    // Stays set until the provider confirms the end, which keeps a second purchase and the
    // deletion of the account blocked. A late event says nothing about a confirmed one.
    const charging = takenBack && !stopping && (authoritative || !current || current.paymentHeld);
    if (takenBack && !stopping) {
      alert(
        `Subscription ${incoming.id} is still charged at the provider although its held ` +
          `payment was taken back: cancel it there`,
      );
    }
    // Cancelled is final: a resent older event must not bring the subscription back.
    if (!authoritative && current?.status === 'canceled' && !ENDED.includes(status)) {
      const end = incoming.current_period_end_date?.getTime() ?? 0;
      if (end <= (current.currentPeriodEnd?.getTime() ?? 0)) return;
    }
    const named = await this.product(incoming.product, tx);
    // The plan stays as it was: guessing from an unknown product could take away or give too much.
    if (incoming.product && !named && current) {
      alert(`Subscription ${incoming.id} moved to an unknown product`);
    }
    const product =
      named ??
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
      alert(`Subscription of an unknown product: ${incoming.id}`);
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
      purchaseRequestId: purchase?.requestId ?? current?.purchaseRequestId ?? null,
      paymentHeld: charging || (held && status === 'incomplete'),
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
    const saved = await tx.studioSubscription.upsert({
      where: id,
      create: { ...data, studioId, provider, providerSubscriptionId: incoming.id },
      update: data,
    });
    if (charging) this.stopCharging(incoming.id, defer);
    if (isBilled(saved, now) && !(current && isBilled(current, now))) {
      const others = await tx.studioSubscription.findMany({
        where: { studioId, id: { not: saved.id } },
      });
      if (others.some((other) => isBilled(other, now))) {
        alert(`Studio ${studioId} is billed for more than one subscription`);
      }
    }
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
      ...(reversal.checkoutId ? [{ providerCheckoutId: reversal.checkoutId }] : []),
      ...(order ? [{ providerPaymentId: order }] : []),
      ...(requestId ? [{ requestId }] : []),
    ];
    if (ways.length === 0) return null;
    return tx.payment.findFirst({ where: { provider: this.provider.name, OR: ways } });
  }

  /**
   * Whether another processed event carries the refund with this id: the provider may send one
   * refund again under a new event id. It only tells the rule that our stored sum may hold this
   * refund already, never whether that copy had an effect. It runs after the owner's lock, so of
   * two copies delivered at once the second sees the first. Payloads are emptied after 90 days,
   * so a copy resent later than that is taken as new.
   */
  private async counted(refundId: string, eventId: string | undefined, tx: Tx): Promise<boolean> {
    const others = await tx.webhookEvent.count({
      where: {
        provider: this.provider.name,
        eventType: 'refund.created',
        processedAt: { not: null },
        payload: { path: ['id'], equals: refundId },
        ...(eventId === undefined ? {} : { eventId: { not: eventId } }),
      },
    });
    return others > 0;
  }

  /**
   * The share of each other refund id of this purchase that processed events carry, one per id,
   * in the currency we charged; one whose amount cannot be compared counts as 0. The sum is
   * rebuilt from these each time, so a copy whose first event found no purchase is still added.
   * Like `counted`, it runs after the owner's lock and sees only the payloads of the last 90
   * days, so a refund older than that is missing from the sum and a later one is judged without it.
   */
  private async earlierRefunds(payment: Payment, refundId: string, tx: Tx): Promise<number[]> {
    const { providerPaymentId: order, providerCheckoutId: checkout, requestId } = payment;
    const paths = [
      ...(order
        ? [
            ['order'],
            ['order', 'id'],
            ['transaction', 'order'],
            ['transaction', 'order', 'id'],
          ].map((path) => ({ path, value: order }))
        : []),
      ...(checkout
        ? [['checkout'], ['checkout', 'id']].map((path) => ({ path, value: checkout }))
        : []),
      ...[
        ['metadata', 'requestId'],
        ['checkout', 'request_id'],
        ['checkout', 'metadata', 'requestId'],
      ].map((path) => ({ path, value: requestId })),
    ];
    const events = await tx.webhookEvent.findMany({
      where: {
        provider: this.provider.name,
        eventType: 'refund.created',
        processedAt: { not: null },
        OR: paths.map(({ path, value }) => ({ payload: { path, equals: value } })),
      },
      select: { payload: true },
    });
    const shares = new Map<string, number>();
    for (const { payload } of events) {
      const refund = reversalObject.safeParse(payload).data;
      // A renewal's refund carries the purchase's checkout too, but was never added up.
      if (!refund?.id || refund.id === refundId || chargeOf(payment, refund) !== 'purchase') {
        continue;
      }
      const part = refundShare(payment, refund) ?? 0;
      shares.set(refund.id, Math.max(part, shares.get(refund.id) ?? 0));
    }
    return [...shares.values()];
  }

  /** Once one of two payments for a wedding is taken back, the other one is the purchase. */
  private async keepOne({ weddingId, planKey }: Payment, tx: Tx): Promise<void> {
    if (!weddingId) return;
    const left = await tx.payment.findMany({
      where: { weddingId, planKey, status: 'paid' },
      orderBy: { paidAt: 'asc' },
    });
    if (left.some((payment) => payment.refundDue === null)) return;
    const [first] = left;
    if (first) await tx.payment.update({ where: { id: first.id }, data: { refundDue: null } });
  }

  private stopCharging(providerSubscriptionId: string, defer: Defer): void {
    defer(
      async () => {
        await this.provider.cancelSubscription(providerSubscriptionId);
        await this.db.studioSubscription.updateMany({
          where: { provider: this.provider.name, providerSubscriptionId, status: 'canceled' },
          data: { paymentHeld: false },
        });
      },
      `Subscription ${providerSubscriptionId} could not be cancelled at the provider: ` +
        `cancel it by hand`,
    );
  }

  /**
   * The money of a held subscription went back, so it ends: here at once, and at the provider,
   * which would otherwise charge again next period. Reconciliation retries a refused call.
   */
  private async close({ requestId }: Payment, tx: Tx, defer: Defer): Promise<void> {
    const where = { purchaseRequestId: requestId, status: { notIn: [...ENDED] } };
    const open = await tx.studioSubscription.findMany({ where });
    for (const { id, status, providerSubscriptionId } of open) {
      const charging = status !== 'scheduled_cancel';
      await tx.studioSubscription.update({
        where: { id },
        data: { status: 'canceled', paymentHeld: charging, canceledAt: new Date() },
      });
      if (charging) this.stopCharging(providerSubscriptionId, defer);
    }
  }

  /**
   * A full refund or a dispute takes the purchase away: the Full plan goes, data over the free
   * limits stays readable. A partial refund only records the sum. Money returned for another
   * charge, a renewal, leaves the purchase alone: a subscription follows its own events. The
   * operator is told whenever the studio keeps a plan the money no longer backs. `eventId` is
   * the delivering event's, absent when reconciliation found the transaction.
   */
  async reversed(
    reversal: ReversalObject,
    kind: 'refund' | 'dispute',
    tx: Tx,
    alert: Alert,
    defer: Defer,
    { eventId }: { eventId?: string } = {},
  ): Promise<void> {
    requireSales(this.provider.name);
    const taken = kind === 'refund' ? 'refunded' : 'disputed';
    const order = reversal.order ?? reversal.transaction?.order;
    const found = await this.reversalTarget(reversal, tx);
    if (!found) {
      // Renewal charges have no purchase row of their own.
      alert(`A charge with no purchase was ${taken}: order ${order ?? 'unknown'}`);
      return;
    }
    const payment = await this.lockOwner(found, tx);
    if (!payment) return;
    // A renewal carries the purchase's checkout and metadata: only the order tells them apart.
    const charge = chargeOf(payment, reversal);
    if (charge === 'other') {
      alert(
        `A charge other than the purchase was ${taken}: payment ${payment.id}, ` +
          `order ${order ?? 'unknown'}`,
      );
      return;
    }
    if (charge === 'unknown') {
      // A held subscription is closed only by a reversal of its purchase, so it may still charge.
      const held =
        payment.status === 'held'
          ? '; it is held: check whether its subscription is still charged'
          : '';
      alert(
        `Cannot tell which charge was ${taken}: payment ${payment.id}, ` +
          `order ${order ?? 'unknown'}; nothing was changed, check it at the provider${held}`,
      );
      return;
    }
    if (kind === 'refund') {
      // Both after the owner's lock, so a copy delivered at the same time is seen.
      const counted = reversal.id !== undefined && (await this.counted(reversal.id, eventId, tx));
      const earlier =
        reversal.id === undefined ? [] : await this.earlierRefunds(payment, reversal.id, tx);
      const verdict = judgeRefund({ payment, refund: reversal, counted, earlier });
      const grown = verdict.refunded > (payment.refundedAmountMinor ?? 0);
      if (grown) {
        await tx.payment.update({
          where: { id: payment.id },
          data: { refundedAmountMinor: verdict.refunded },
        });
      }
      if (verdict.rule === 'incomparable' && payment.status !== 'refunded') {
        alert(
          `Refund of payment ${payment.id} cannot be compared with what was paid; plan kept, ` +
            `check order ${order ?? 'unknown'}`,
        );
      }
      if (verdict.doubtful && payment.status !== 'refunded') {
        alert(
          `Refunds of payment ${payment.id} may add up to all of it; plan kept, ` +
            `check order ${order ?? 'unknown'}`,
        );
      }
      if (!verdict.full) {
        if (grown && payment.status !== 'refunded') {
          await this.record(payment, 'billing.partially_refunded', tx);
        }
        return;
      }
    }
    if (payment.status === 'refunded') return;
    await tx.payment.update({
      where: { id: payment.id },
      data:
        kind === 'refund' ? { status: 'refunded', refundedAt: new Date() } : { status: 'disputed' },
    });
    await this.keepOne(payment, tx);
    if (payment.status === 'held') await this.close(payment, tx, defer);
    await this.record(payment, `billing.${taken}`, tx);
    if (payment.studioId && payment.status !== 'held') {
      alert(`A subscription charge was ${taken}: payment ${payment.id}`);
    }
  }

  /** The operator's answer to a held payment: what was bought is granted after all. */
  async accept(reference: string, tx: Tx): Promise<Payment> {
    requireSales(this.provider.name);
    const found = await tx.payment.findFirst({
      where: {
        provider: this.provider.name,
        OR: [{ id: reference }, { requestId: reference }, { providerPaymentId: reference }],
      },
    });
    const payment = found && (await this.lockOwner(found, tx));
    if (!payment) throw new AppError('not_found', 'No such payment');
    if (payment.status !== 'held') {
      throw new AppError('conflict', `Only a held payment can be accepted, not ${payment.status}`);
    }
    if (!payment.weddingId && !payment.studioId) {
      throw new AppError('conflict', 'Its wedding or studio is gone: refund it instead');
    }
    const own = await tx.studioSubscription.findFirst({
      where: { purchaseRequestId: payment.requestId },
    });
    const twice = await this.boughtTwice(payment, own?.providerSubscriptionId, tx);
    const accepted = await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'paid', refundDue: twice ? 'duplicate' : null },
    });
    await this.record(accepted, 'billing.accepted', tx);
    return accepted;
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
