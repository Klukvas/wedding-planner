import { describe, expect, it } from 'vitest';
import {
  checkoutObject,
  productObject,
  reversalObject,
  subscriptionObject,
  transactionObject,
} from '../../src/modules/billing/objects.js';

// Shapes as the provider documents them; ids and addresses are made up.
const metadata = { requestId: 'req_1', studioId: 'studio_1' };
const subscription = {
  id: 'sub_1',
  object: 'subscription',
  product: { id: 'prod_1', price: 1900 },
  customer: { id: 'cust_1', email: 'buyer@example.com' },
  status: 'active',
  current_period_start_date: '2026-12-01T00:00:00.000Z',
  current_period_end_date: '2027-01-01T00:00:00.000Z',
  metadata,
  mode: 'test',
};
const transaction = {
  id: 'tran_1',
  object: 'transaction',
  order: 'ord_1',
  status: 'partialRefund',
  amount: 3900,
  amount_paid: 4797,
  refunded_amount: 1000,
  currency: 'EUR',
  mode: 'test',
};
const checkout = { id: 'ch_1', request_id: 'req_1', metadata, mode: 'test' };

describe('provider objects', () => {
  it.each(['', '  \t\n'])('treats blank identifiers %j as absent in both forms', (blank) => {
    expect(checkoutObject.safeParse({ id: blank }).success).toBe(false);
    expect(subscriptionObject.safeParse({ id: blank }).success).toBe(false);
    for (const ref of [blank, { id: blank }]) {
      const page = checkoutObject.parse({
        ...checkout,
        request_id: blank,
        metadata: { requestId: blank },
        subscription: ref,
        order: { id: blank, transaction: ref },
      });
      expect(page.request_id).toBeUndefined();
      expect(page.metadata.requestId).toBeUndefined();
      expect(page.subscriptionId).toBeUndefined();
      expect(page.order?.id).toBeUndefined();
      expect(page.order?.transaction).toBeUndefined();
      expect(checkoutObject.parse({ ...checkout, order: ref }).order?.id).toBeUndefined();
      expect(subscriptionObject.parse({ ...subscription, customer: ref }).customer).toBeUndefined();
      const reversal = reversalObject.parse({
        id: blank,
        transaction: ref,
        checkout: ref,
        order: ref,
        subscription: ref,
      });
      expect(reversal.id).toBeUndefined();
      expect(reversal.transaction?.id).toBeUndefined();
      expect(reversal.checkoutId).toBeUndefined();
      expect(reversal.order).toBeUndefined();
      expect(reversal.subscription).toBeUndefined();
      const nested = reversalObject.parse({
        checkout: { ...checkout, request_id: blank },
        transaction: { ...transaction, id: blank, order: ref, subscription: ref },
      });
      expect(nested.checkout?.request_id).toBeUndefined();
      expect(nested.transaction?.id).toBeUndefined();
      expect(nested.transaction?.order).toBeUndefined();
      expect(nested.transaction?.subscription).toBeUndefined();
    }
  });

  it('reads a checkout with its subscription expanded or as an id', () => {
    const nested = checkoutObject.parse({
      ...checkout,
      status: 'completed',
      product: 'prod_1',
      order: { id: 'ord_1', amount_paid: 1900, currency: 'USD' },
      subscription,
    });
    expect(nested).toMatchObject({
      id: 'ch_1',
      mode: 'test',
      product: 'prod_1',
      subscriptionId: 'sub_1',
      subscription: { id: 'sub_1', product: 'prod_1', customer: 'cust_1', mode: 'test' },
    });

    const bare = checkoutObject.parse({ ...checkout, subscription: 'sub_1' });
    expect(bare.subscription).toBeUndefined();
    expect(bare.subscriptionId).toBe('sub_1');

    const none = checkoutObject.parse({ ...checkout, subscription: { status: 'active' } });
    expect(none.subscription).toBeUndefined();
    expect(none.subscriptionId).toBeUndefined();
  });

  it('reads the mode of a subscription and a transaction', () => {
    expect(subscriptionObject.parse(subscription).mode).toBe('test');
    expect(transactionObject.parse(transaction)).toMatchObject({
      currency: 'EUR',
      mode: 'test',
      amount_paid: 4797,
    });
    expect(transactionObject.parse({ ...transaction, mode: 7, currency: null })).toMatchObject({
      mode: undefined,
      currency: undefined,
      amount_paid: 4797,
    });
  });

  it('reads a refund with everything expanded', () => {
    const refund = reversalObject.parse({
      id: 'ref_1',
      object: 'refund',
      status: 'succeeded',
      refund_amount: 1000,
      refund_currency: 'EUR',
      transaction,
      order: { id: 'ord_1', amount_paid: 4797 },
      checkout,
      subscription,
      customer: { id: 'cust_1' },
      metadata,
      mode: 'test',
    });
    expect(refund).toMatchObject({
      id: 'ref_1',
      refund_amount: 1000,
      refund_currency: 'EUR',
      mode: 'test',
      order: 'ord_1',
      subscription: 'sub_1',
      checkoutId: 'ch_1',
      checkout: { id: 'ch_1', request_id: 'req_1', metadata: { requestId: 'req_1' } },
      transaction: { id: 'tran_1', order: 'ord_1', amount_paid: 4797, refunded_amount: 1000 },
      metadata: { requestId: 'req_1', studioId: 'studio_1' },
    });
  });

  it('reads a refund whose related objects are ids only', () => {
    const refund = reversalObject.parse({
      id: 'ref_1',
      refund_amount: 1000,
      refund_currency: 'usd',
      transaction: 'tran_1',
      order: 'ord_1',
      checkout: 'ch_1',
      subscription: 'sub_1',
      mode: 'sandbox',
    });
    expect(refund).toMatchObject({
      id: 'ref_1',
      refund_currency: 'usd',
      mode: 'sandbox',
      order: 'ord_1',
      subscription: 'sub_1',
      checkoutId: 'ch_1',
      checkout: undefined,
    });
    // An id says nothing about the money.
    expect(refund.transaction).toEqual({
      id: 'tran_1',
      order: undefined,
      status: undefined,
      amount: undefined,
      amount_paid: undefined,
      refunded_amount: undefined,
      currency: undefined,
      mode: undefined,
    });
  });

  it('reads a bare refund and drops what it cannot read', () => {
    const bare = reversalObject.parse({});
    const read = [
      'id',
      'refund_amount',
      'refund_currency',
      'transaction',
      'checkout',
      'checkoutId',
      'subscription',
      'mode',
    ] as const;
    for (const key of read) expect(bare[key]).toBeUndefined();
    const odd = reversalObject.parse({
      id: 5,
      refund_amount: -1,
      transaction: 42,
      checkout: { request_id: 'req_1' },
      subscription: {},
    });
    expect(odd).toMatchObject({
      id: undefined,
      refund_amount: undefined,
      transaction: undefined,
      checkout: undefined,
      checkoutId: undefined,
      subscription: undefined,
    });
  });

  it('keeps a dispute readable when it comes as a reconciled transaction', () => {
    const parsed = transactionObject.parse({ ...transaction, status: 'chargedBack' });
    const reversal = reversalObject.parse({ transaction: parsed, order: parsed.order });
    expect(reversal).toMatchObject({ order: 'ord_1', transaction: { status: 'chargedBack' } });
  });

  it('reads a product', () => {
    const product = productObject.parse({
      id: 'prod_1',
      object: 'product',
      name: 'Full',
      price: 3900,
      currency: 'USD',
      billing_type: 'onetime',
      billing_period: 'once',
      status: 'active',
      mode: 'test',
    });
    expect(product).toMatchObject({
      id: 'prod_1',
      price: 3900,
      currency: 'USD',
      billing_type: 'onetime',
      billing_period: 'once',
      status: 'active',
      mode: 'test',
    });
    const recurring = productObject.parse({
      id: 'prod_2',
      price: '1900',
      billing_type: 'recurring',
    });
    expect(recurring.price).toBeUndefined();
    expect(recurring.billing_period).toBeUndefined();
    expect(productObject.safeParse({ price: 3900 }).success).toBe(false);
  });
});
