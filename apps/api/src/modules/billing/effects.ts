/**
 * What provider events do to our data. A reversal event only schedules a check of the provider's
 * record. Changes take the owner's lock and are harmless when repeated.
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
import {
  isSubscriptionActive,
  SUBSCRIPTION_STATUSES,
  type SubscriptionStatus,
} from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import type { Db, Payment, StudioSubscription } from '@wp/db';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import type { Tx } from '../../infra/transaction.js';
import { readCharges, type Charge } from '../../providers/payments/charges.js';
import { parseFakeProductId } from '../../providers/payments/fake.js';
import {
  PAYMENTS,
  requireSales,
  type PaymentProvider,
  type ProviderEvent,
} from '../../providers/payments/payments.js';
import { BillingAlerts, type Alert, type Defer } from './alerts.js';
import {
  checkoutObject,
  providerReference,
  reversalObject,
  subscriptionObject,
  type CheckoutObject,
  type ReversalObject,
  type SubscriptionObject,
} from './objects.js';
import { PaymentWebhooks } from './payment-webhooks.js';
import { confirmedMoney, matchesCheckout, checkMoney, reversalTarget } from './purchase-charge.js';
import { judgeCharge, refundAmount, type Reversal } from './refund-rule.js';
import { SubscriptionRefunds } from './subscription-refunds.js';

interface Product {
  planKey: PlanKey;
  currency: PriceCurrency;
  interval: BillingInterval;
}

const ENDED: readonly SubscriptionStatus[] = ['canceled', 'expired'];
/** While a renewal is failing, a period the provider already rolled over must not count. */
const UNPAID: readonly SubscriptionStatus[] = ['past_due', 'unpaid'];

const orderConflict = (order: string | null, row: Charge) =>
  order && row.order != null && providerReference.safeParse(row.order).data !== order;

const statusOf = (value: string | undefined): SubscriptionStatus | undefined =>
  SUBSCRIPTION_STATUSES.find((status) => status === value);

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
    private readonly refunds: SubscriptionRefunds,
    private readonly alerts: BillingAlerts,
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
      const taken = type === 'refund.created' ? 'refunded' : 'disputed';
      if (!reversal.success) unreadable();
      else await this.signal(reversal.data, taken, tx, alert, defer);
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

  // Recovery and delivery must agree on the same references and amount, even when they race.
  private async checkoutFacts(
    found: Payment,
    checkout: CheckoutObject,
    tx: Tx,
    alert: Alert,
    completed = true,
  ) {
    const payment = await this.lockOwner(found, tx);
    if (!payment || !matchesCheckout(payment, checkout, alert)) return;
    const confirmed = completed ? confirmedMoney(payment, checkout.order, alert) : {};
    const data = {
      ...confirmed,
      providerCheckoutId: payment.providerCheckoutId ?? checkout.id,
      providerPaymentId: payment.providerPaymentId ?? checkout.order?.id,
      providerTransactionId: payment.providerTransactionId ?? checkout.order?.transaction,
    };
    return { payment, data };
  }

  async recoverCharge(found: Payment) {
    requireSales(this.provider.name);
    if (!found.providerCheckoutId) return this.unknownCharge(found);
    let checkout;
    try {
      const raw = await this.provider.getCheckout(found.providerCheckoutId);
      if (raw && raw.status !== undefined && raw.status !== 'completed') {
        if (found.status === 'pending' || found.status === 'failed') return;
        return this.unknownCharge(found);
      }
      checkout = checkoutObject.parse(raw);
    } catch (error) {
      this.alerts.logFailure(error, `Could not recover the checkout for payment ${found.id}`);
      return this.unknownCharge(found);
    }
    // Two sparse replies can each supply one of the missing references.
    return this.alerts.transaction(async (tx, alert) => {
      const facts = await this.checkoutFacts(
        found,
        checkout,
        tx,
        alert,
        checkout.status === 'completed',
      );
      if (facts) return tx.payment.update({ where: { id: found.id }, data: facts.data });
    });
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
    const facts = await this.checkoutFacts(found, checkout, tx, alert);
    if (!facts) return;
    const { payment, data } = facts;

    const first = payment.status === 'pending' || payment.status === 'failed';
    // Judged once; a later event with fuller facts may lift a hold, never add one.
    const money = await checkMoney(payment, checkout.order, tx);
    const problem =
      !payment.weddingId && !payment.studioId
        ? 'orphaned'
        : checkout.product && checkout.product !== payment.providerProductId
          ? 'product'
          : money === 'exempt'
            ? null
            : money;
    const lifted = payment.status === 'held' && problem === null;
    const judged = first || lifted;
    const verdict = !judged
      ? null
      : (problem ??
        ((await this.boughtTwice(payment, checkout.subscriptionId, tx)) ? 'duplicate' : null));
    const held = verdict !== null && HELD.has(verdict);
    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: {
        refundDue: judged ? verdict : undefined,
        paidAt: judged ? (payment.paidAt ?? at) : undefined,
        status: judged ? (held ? 'held' : 'paid') : undefined,
        ...data,
      },
    });
    if (!judged) return;
    if (first) await this.record(updated, 'billing.paid', tx);
    if (money === 'exempt' && !held) {
      alert(`Payment accepted below the price, no tax was charged: payment ${updated.id}`);
    }
    if (verdict) {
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
    if (held) {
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
    const owner =
      !known && requestId ? await tx.payment.findUnique({ where: { requestId } }) : null;
    const studioId = known?.studioId ?? owner?.studioId ?? incoming.metadata.studioId;
    if (!studioId || !(await tx.studio.findUnique({ where: { id: studioId } }))) {
      alert(`Subscription without a studio: ${incoming.id}`, requestId && `no-studio:${requestId}`);
      return;
    }
    await lockStudioRow(tx, studioId);
    // The checkout or its reversal may have committed while we waited for the studio.
    const current = await tx.studioSubscription.findUnique({ where: id });
    const link = current?.purchaseRequestId ?? requestId;
    const purchase = link ? await tx.payment.findUnique({ where: { requestId: link } }) : null;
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
        `still-charged:${purchase.id}`,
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
      alert(
        `Subscription ${incoming.id} moved to an unknown product`,
        purchase ? `product:${purchase.id}` : undefined,
      );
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
    if (charging) this.stopCharging(incoming.id, purchase.id, defer);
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

  private stopCharging(providerSubscriptionId: string, payment: string, defer: Defer): void {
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
      `held-cancel:${payment}`,
    );
  }

  /**
   * The money of a held subscription went back, so it ends: here at once, and at the provider,
   * which would otherwise charge again next period. Reconciliation retries a refused call.
   */
  private async close({ requestId, id: payment }: Payment, tx: Tx, defer: Defer): Promise<void> {
    const where = { purchaseRequestId: requestId, status: { notIn: [...ENDED] } };
    const open = await tx.studioSubscription.findMany({ where });
    for (const { id, status, providerSubscriptionId } of open) {
      const charging = status !== 'scheduled_cancel';
      await tx.studioSubscription.update({
        where: { id },
        data: { status: 'canceled', paymentHeld: charging, canceledAt: new Date() },
      });
      if (charging) this.stopCharging(providerSubscriptionId, payment, defer);
    }
  }

  private async signal(
    reversal: ReversalObject,
    taken: 'refunded' | 'disputed',
    tx: Tx,
    alert: Alert,
    defer: Defer,
  ) {
    const payment = await reversalTarget(this.provider.name, reversal, tx);
    const order = reversal.order ?? reversal.transaction?.order;
    if (!payment)
      return alert(`A charge with no purchase was ${taken}: order ${order ?? 'unknown'}`);
    defer(async () => {
      const result = await this.checkCharge(payment);
      // A sparse checkout may only have identified the purchase during this check.
      const field = reversal.transaction?.id ? 'providerTransactionId' : 'providerPaymentId';
      const named = reversal.transaction?.id ?? order;
      if (named) {
        const purchase =
          payment[field] ??
          (
            await this.db.payment.findUnique({
              where: { id: payment.id },
              select: { providerTransactionId: true, providerPaymentId: true },
            })
          )?.[field];
        if (purchase && named !== purchase)
          this.alerts.raise(
            `A charge other than the purchase was ${taken}: payment ${payment.id}, order ${order ?? 'unknown'}`,
          );
      }
      // A renewal refund can race the purchase refund. afterRefund checks the committed status.
      if (payment.studioId && (result === 'refunded' || taken === 'refunded'))
        await this.refunds.afterRefund(this, payment.id);
    }, `Could not check refunded payment ${payment.id}`);
  }

  private async unknownCharge({ id }: Payment, alert?: Alert) {
    const key = `charge-unknown:${id}`;
    const message = `Unknown charge of payment ${id}, check it at the provider`;
    if (alert) alert(message, key);
    else await this.alerts.tell(key, message);
  }

  /** A daily status page already contains the same record we look up by order for a webhook. */
  async checkCharge(found: Payment, listed?: Charge) {
    requireSales(this.provider.name);
    if (!['paid', 'held', 'disputed'].includes(found.status)) return;
    let payment, row;
    try {
      payment =
        found.providerTransactionId && (listed || found.providerPaymentId)
          ? found
          : await this.recoverCharge(found);
      if (!payment) return;
      const { providerPaymentId: order, providerTransactionId: id } = payment;
      if (!id) return this.unknownCharge(found);
      // Recovery by order can discover a different charge on the same order.
      if (listed && listed.id !== id) return;
      row = listed;
      if (!row && order)
        row = (await readCharges(this.provider, { order_id: order })).find(
          (item) => item.id === id,
        );
      if (!row || orderConflict(order, row)) return this.unknownCharge(found);
    } catch (error) {
      this.alerts.logFailure(error, `Could not check the charge for payment ${found.id}`);
      return this.unknownCharge(found);
    }
    const result = judgeCharge(row);
    if (result.kind === 'unknown') return this.unknownCharge(found);
    if (result.kind === 'paid') return;
    return this.applyCharge(payment, row, result);
  }

  private applyCharge(payment: Payment, row: Charge, result: Reversal) {
    return this.alerts.transaction(async (tx, alert, defer) => {
      const current = await this.lockOwner(payment, tx);
      if (!current || !['paid', 'held', 'disputed'].includes(current.status)) return;
      // A checkout can fill the order while the provider read is in flight.
      if (
        current.providerCheckoutId !== payment.providerCheckoutId ||
        current.providerTransactionId !== row.id ||
        orderConflict(current.providerPaymentId, row)
      )
        return this.unknownCharge(current, alert);
      const { kind } = result;
      if (current.status === 'disputed' && kind === 'disputed') return;
      const refundedAmountMinor = refundAmount(current, result);
      const where = { id: current.id };
      if (kind === 'partly') {
        if (refundedAmountMinor === null) {
          alert(
            `Cannot convert partial refund for payment ${current.id}`,
            `conversion:${current.id}`,
          );
        }
        if (!refundedAmountMinor) return;
        await tx.payment.update({ where, data: { refundedAmountMinor } });
        await this.record(current, 'billing.partially_refunded', tx);
        return;
      }
      await tx.payment.update({
        where,
        data: {
          status: kind,
          refundedAmountMinor: refundedAmountMinor ?? undefined,
          refundedAt: kind === 'refunded' ? new Date() : undefined,
        },
      });
      await this.keepOne(current, tx);
      // A dispute can precede the refund and replace the held status.
      if (current.status === 'held' || HELD.has(current.refundDue ?? ''))
        await this.close(current, tx, defer);
      else if (current.studioId) {
        // The reporter groups by call site. A refund can follow a dispute within the same window.
        const { id } = current;
        if (kind === 'disputed')
          alert(`A subscription charge was disputed: payment ${id}`, `disputed:${id}`);
        else alert(`A subscription charge was refunded: payment ${id}`, `refunded:${id}`);
      }
      await this.record(current, `billing.${kind}`, tx);
      return kind;
    });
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
