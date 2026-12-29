import type { RefundReason } from '@wp/core/contracts/billing';
import type { Payment } from '@wp/db';
import type { Tx } from '../../infra/transaction.js';
import type { Alert } from './alerts.js';
import type { CheckoutObject, OrderObject, ReversalObject } from './objects.js';

const ROUNDING_MINOR = 1;
/** The highest VAT rate in the EU: the most an exempt buyer can save on a price with tax in. */
const HIGHEST_TAX = 0.27;

/** What is wrong with the money of an order; `exempt` when it is right only without tax. */
export async function checkMoney(
  payment: Payment,
  order: OrderObject | undefined,
  tx: Tx,
): Promise<RefundReason | 'exempt' | null> {
  // A lower price today also honours a checkout opened at the old one.
  const { planKey, currency, interval, amountMinor } = payment;
  const today = await tx.planPrice.findFirst({ where: { planKey, currency, interval } });
  const price = Math.min(amountMinor, today?.amountMinor ?? amountMinor);
  const charged = order?.amount_paid ?? order?.amount_due ?? order?.amount;
  if (!order?.currency || charged === undefined) return 'unverified';
  if (order.currency.toUpperCase() !== currency) return 'currency';
  if ((order.discount_amount ?? 0) > ROUNDING_MINOR) return 'underpaid';
  if (charged >= price - ROUNDING_MINOR) return null;
  const net = Math.floor(price / (1 + HIGHEST_TAX));
  return order.tax_amount === 0 && charged >= net - ROUNDING_MINOR ? 'exempt' : 'underpaid';
}

/** A redelivery can fill gaps only if its references still identify this purchase. */
export function matchesCheckout(payment: Payment, checkout: CheckoutObject, alert: Alert) {
  const request = checkout.request_id ?? checkout.metadata.requestId;
  const order = checkout.order?.id;
  if (
    (request && request !== payment.requestId) ||
    (payment.providerCheckoutId && payment.providerCheckoutId !== checkout.id) ||
    (payment.providerPaymentId && order && payment.providerPaymentId !== order)
  ) {
    alert(
      `Checkout ${checkout.id} changed the references of payment ${payment.id}, kept the original`,
      `checkout-references:${payment.id}`,
    );
    return false;
  }
  const transaction = checkout.order?.transaction;
  if (
    transaction &&
    payment.providerTransactionId &&
    transaction !== payment.providerTransactionId
  ) {
    alert(
      `Checkout ${checkout.id} changed the transaction of payment ${payment.id}, kept the original`,
      `checkout-transaction:${payment.id}`,
    );
    return false;
  }
  return true;
}

/** Only a confirmed charge belongs in the payment history. Redeliveries may fill gaps. */
export function confirmedMoney(payment: Payment, order: OrderObject | undefined, alert: Alert) {
  const paid = order?.amount_paid;
  const currency = order?.currency?.toUpperCase();
  const invalidTotal = paid !== undefined && paid < (payment.refundedAmountMinor ?? 0);
  if (
    invalidTotal ||
    (paid !== undefined && payment.paidAmountMinor !== null && payment.paidAmountMinor !== paid) ||
    (currency && payment.paidCurrency && payment.paidCurrency !== currency)
  ) {
    alert(
      `Checkout changed the paid amount or currency of payment ${payment.id}, kept the original`,
      `checkout-money:${payment.id}`,
    );
  }
  // A refund share confirms neither the currency nor the total charged.
  const total = payment.paidAmountMinor ?? (invalidTotal ? undefined : paid);
  return {
    paidAmountMinor: total,
    paidCurrency: payment.paidCurrency ?? currency,
    refundedAmountMinor: payment.status === 'refunded' ? total : undefined,
  };
}

/** Weaker references may point to the original purchase of a different charge. */
export async function reversalTarget(
  provider: string,
  reversal: ReversalObject,
  tx: Tx,
): Promise<Payment | null> {
  const providerTransactionId = reversal.transaction?.id;
  if (providerTransactionId) {
    const exact = await tx.payment.findUnique({
      where: { provider_providerTransactionId: { provider, providerTransactionId } },
    });
    if (exact) return exact;
  }
  const requestId =
    reversal.checkout?.request_id ??
    reversal.checkout?.metadata.requestId ??
    reversal.metadata.requestId;
  const order = reversal.order ?? reversal.transaction?.order;
  for (const where of [
    order && { providerPaymentId: order },
    reversal.checkoutId && { providerCheckoutId: reversal.checkoutId },
    requestId && { requestId },
  ]) {
    if (!where) continue;
    const found = await tx.payment.findFirst({ where: { provider, ...where } });
    if (found) return found;
  }
  const providerSubscriptionId = reversal.subscription ?? reversal.transaction?.subscription;
  if (providerSubscriptionId) {
    const link = await tx.studioSubscription.findUnique({
      where: { provider_providerSubscriptionId: { provider, providerSubscriptionId } },
    });
    if (link?.purchaseRequestId)
      return tx.payment.findFirst({ where: { provider, requestId: link.purchaseRequestId } });
  }
  return null;
}
