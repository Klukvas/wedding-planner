/**
 * What a refund does to a purchase, decided from the facts alone. Only a full refund takes the
 * plan away: full means what has gone back reaches what was paid, compared in one currency.
 * The provider states `refund_amount` in the buyer's currency and asks to compare it with the
 * transaction's `amount_paid`; our own sums are in the currency we charged. Whatever cannot be
 * compared keeps the plan and is left to the operator.
 */
import type { Payment } from '@wp/db';
import type { ReversalObject } from './objects.js';

/** Slack for a share converted from another currency, which is rounded down each time. */
export const ROUNDING_MINOR = 1;

/** Which charge of a payment a refund or dispute is about. */
export type Charge = 'purchase' | 'other' | 'unknown';

/** When a subscription started on `start` is charged again at the earliest. */
const renewal = (start: Date, interval: 'month' | 'year'): Date => {
  const next = new Date(start);
  if (interval === 'month') next.setUTCMonth(next.getUTCMonth() + 1);
  else next.setUTCFullYear(next.getUTCFullYear() + 1);
  return next;
};

/**
 * The purchase itself, another charge (a renewal), or a charge that cannot be told. Only the
 * order says which charge it is: a renewal carries the purchase's metadata and checkout too.
 */
export function chargeOf(
  payment: Pick<Payment, 'providerPaymentId' | 'interval' | 'paidAt' | 'createdAt'>,
  reversal: Pick<ReversalObject, 'order' | 'transaction'>,
  now = new Date(),
): Charge {
  const order = reversal.order ?? reversal.transaction?.order;
  if (order && payment.providerPaymentId) {
    return order === payment.providerPaymentId ? 'purchase' : 'other';
  }
  // A one-time product is charged once.
  if (payment.interval === 'once') return 'purchase';
  // Not judged yet: the first charge is the only one there can be, until a renewal could have
  // been charged.
  if (payment.paidAt === null) {
    return now < renewal(payment.createdAt, payment.interval) ? 'purchase' : 'unknown';
  }
  return 'unknown';
}

/** `part` of `whole` as the same share of `ours`, rounded down, in whole numbers only. */
export const share = (part: number, whole: number, ours: number): number =>
  part >= whole ? ours : Number((BigInt(ours) * BigInt(part)) / BigInt(whole));

/**
 * The row of the decision table that applied:
 * - `total`: the transaction's running refunded total against its amount paid;
 * - `refund`: this refund against the transaction's amount paid;
 * - `status`: only the transaction's status, `refunded`;
 * - `ours`: this refund against our own sum, in the same currency;
 * - `partial`: only the transaction's status, `partialRefund`;
 * - `incomparable`: nothing to compare; the plan stays and the operator should look.
 */
export type RefundRule = 'total' | 'refund' | 'status' | 'ours' | 'partial' | 'incomparable';

export interface RefundFacts {
  payment: Pick<
    Payment,
    'currency' | 'amountMinor' | 'paidCurrency' | 'paidAmountMinor' | 'refundedAmountMinor'
  >;
  refund: Pick<ReversalObject, 'id' | 'refund_amount' | 'refund_currency' | 'transaction'>;
  /**
   * Another processed event carries a refund with this id: this is a resent copy. It only
   * silences the doubt about our stored sum when that sum already holds this refund's share.
   */
  counted?: boolean;
  /**
   * The shares, in the currency we charged, of the OTHER refund ids of this payment that
   * processed events carry, one per id. A refund with an id is added up from these and its own
   * share alone, so a resent copy gives the same sum however often it comes, and one whose
   * first copy found no purchase is still added. Never our stored sum: it may come from
   * reconciliation, which cannot say which refunds it holds.
   */
  earlier?: readonly number[];
}

export interface RefundVerdict {
  rule: RefundRule;
  /** The whole payment has gone back: the plan goes. */
  full: boolean;
  /** What has gone back, in the currency we charged: never less than before nor above paid. */
  refunded: number;
  /**
   * Set when refunds were added up and fell short, while our stored sum, which events cannot
   * explain (reconciliation, or payloads already emptied), would reach what was paid with this
   * refund, unless it is a resent copy whose share that sum already holds: the plan stays and
   * the operator should look.
   */
  doubtful?: true;
}

const upper = (value: string | undefined) => value?.toUpperCase();

type Paid = RefundFacts['payment'];
type Refund = RefundFacts['refund'];

/** What a refund compares with: its own amount against the transaction's, or against ours. */
function measure(payment: Paid, refund: Refund) {
  const ours = upper(payment.paidCurrency ?? payment.currency);
  const paid = payment.paidAmountMinor ?? payment.amountMinor;
  const money = refund.transaction;
  // `amount` may be the price before tax, so only what was paid is compared.
  const theirs = money?.amount_paid || undefined;
  const amount = refund.refund_amount;
  const currency = upper(refund.refund_currency);
  const moneyCurrency = upper(money?.currency);
  const otherCurrency = currency && moneyCurrency && currency !== moneyCurrency;
  const against =
    theirs !== undefined && amount !== undefined && !otherCurrency
      ? 'theirs'
      : amount !== undefined && currency !== undefined && currency === ours
        ? 'ours'
        : null;
  return { ours, paid, money, theirs, amount, moneyCurrency, against };
}

/**
 * This refund alone in the currency we charged, rounded down; undefined when unknown. One that
 * states no amount but the transaction's running total counts by that total, which holds it.
 */
export function refundShare(payment: Paid, refund: Refund): number | undefined {
  const { paid, money, theirs, amount, against } = measure(payment, refund);
  if (against === 'theirs') return share(amount!, theirs!, paid);
  if (against === 'ours') return Math.min(paid, amount!);
  const total = money?.refunded_amount || undefined;
  if (amount === undefined && theirs !== undefined && total !== undefined) {
    return share(total, theirs, paid);
  }
  return undefined;
}

export function judgeRefund({
  payment,
  refund,
  counted = false,
  earlier = [],
}: RefundFacts): RefundVerdict {
  const { ours, paid, money, theirs, amount, moneyCurrency, against } = measure(payment, refund);
  const before = payment.refundedAmountMinor ?? 0;
  const total = money?.refunded_amount || undefined;
  const status = money?.status;
  // A refund without an id cannot be told from a resent copy, so it is never added up.
  const adds = refund.id !== undefined;
  // Never added to our stored sum: reconciliation may have stored this very refund in it.
  const counter = earlier.reduce((sum, part) => sum + part, 0);
  // The stored sum may hold this refund already when a copy of it was processed and the sum
  // covers its share. No row says whether that copy had an effect, so a copy that did nothing
  // stays silent here when a sum this large came from reconciliation alone, or from events whose
  // payloads were emptied after 90 days; the daily reconciliation reads the running total and
  // settles it.
  const inStored = (part: number) => counted && before >= part;

  const verdict = (rule: RefundRule, full: boolean, sum: number, doubt = false): RefundVerdict => {
    // The transaction's status has the last word.
    const whole = status === 'refunded' || (status !== 'partialRefund' && full);
    // A whole refund gave back all that was paid, even when converted shares fell short by
    // their rounding; a partial one keeps the rounded-down sum.
    const refunded = whole ? paid : Math.max(before, Math.min(paid, sum));
    // A transaction that says partialRefund settles the doubt.
    return doubt && !whole && status !== 'partialRefund'
      ? { rule, full: whole, refunded, doubtful: true }
      : { rule, full: whole, refunded };
  };

  if (theirs !== undefined && total !== undefined) {
    return verdict('total', total >= theirs, share(total, theirs, paid));
  }
  if (against === 'theirs') {
    const part = share(amount!, theirs!, paid);
    if (amount! >= theirs! || !adds) return verdict('refund', amount! >= theirs!, part);
    // Each converted share is rounded down; a sum that falls short by that alone is whole.
    const slack = theirs === paid ? 0 : ROUNDING_MINOR * (earlier.length + 1);
    return verdict(
      'refund',
      counter + part >= paid - slack,
      counter + part,
      !inStored(part) && before + part >= paid - slack,
    );
  }
  if (status === 'refunded') return verdict('status', true, paid);
  if (against === 'ours') {
    if (total !== undefined && moneyCurrency === ours) return verdict('ours', total >= paid, total);
    if (!adds) return verdict('ours', amount! >= paid, amount!);
    const sum = counter + amount!;
    return verdict('ours', sum >= paid, sum, !inStored(amount!) && before + amount! >= paid);
  }
  if (status === 'partialRefund') return verdict('partial', false, before);
  return verdict('incomparable', false, before);
}
