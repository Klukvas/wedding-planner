/** A permissive parse alone is not evidence: check every field the billing rules read. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  checkoutObject,
  productObject,
  reversalObject,
  subscriptionObject,
  transactionObject,
} from '../../src/modules/billing/objects.js';
import { CreemPayments } from '../../src/providers/payments/creem.js';

type Raw = Record<string, unknown>;
const directory = new URL('../fixtures/creem/', import.meta.url);
const samples = readdirSync(directory).filter((name) => name.endsWith('.json'));
const reference = (value: unknown) =>
  typeof value === 'string' ? value : (value as Raw | null)?.id;

function fields(raw: Raw, parsed: Raw, names: string[]) {
  for (const name of names) {
    if (raw[name] != null) expect(parsed[name], name).toEqual(raw[name]);
  }
}

function metadata(raw: Raw, parsed: Raw) {
  if (!raw.metadata) return;
  const source = raw.metadata as Raw;
  const kept = parsed.metadata as Raw;
  fields(source, kept, ['requestId', 'studioId', 'weddingId', 'userId']);
  if (source.planKey)
    expect(kept.order).toEqual({
      planKey: source.planKey,
      currency: source.currency,
      interval: source.interval,
      amountMinor: Number(source.amountMinor),
    });
}

function product(raw: Raw) {
  fields(raw, productObject.parse(raw), [
    'id',
    'price',
    'currency',
    'billing_type',
    'billing_period',
    'status',
    'mode',
  ]);
}

function transaction(raw: Raw) {
  const parsed = transactionObject.parse(raw);
  fields(raw, parsed, [
    'id',
    'amount',
    'amount_paid',
    'currency',
    'status',
    'refunded_amount',
    'created_at',
    'mode',
  ]);
  expect(parsed.order).toBe(reference(raw.order));
  expect(parsed.subscription).toBe(reference(raw.subscription));
  expect(reversalObject.parse({ transaction: raw }).transaction).toEqual(parsed);
}

function subscription(raw: Raw) {
  const parsed = subscriptionObject.parse(raw);
  fields(raw, parsed, ['id', 'status', 'mode', 'updated_at']);
  metadata(raw, parsed);
  expect(parsed.product).toBe(reference(raw.product));
  expect(parsed.customer).toBe(reference(raw.customer));
  for (const key of ['current_period_start_date', 'current_period_end_date', 'canceled_at']) {
    if (key in raw) expect(parsed[key]).toEqual(raw[key] ? new Date(String(raw[key])) : null);
  }
  if (typeof raw.product === 'object') product(raw.product as Raw);
  if (raw.last_transaction) transaction(raw.last_transaction as Raw);
}

function checkout(raw: Raw) {
  const parsed = checkoutObject.parse(raw);
  fields(raw, parsed, ['id', 'request_id', 'status', 'mode']);
  metadata(raw, parsed);
  expect(parsed.product).toBe(reference(raw.product));
  if (typeof raw.product === 'object') product(raw.product as Raw);
  if (raw.order) {
    const order = raw.order as Raw;
    fields(order, parsed.order!, [
      'id',
      'amount',
      'amount_paid',
      'amount_due',
      'currency',
      'discount_amount',
      'tax_amount',
    ]);
    expect(parsed.order?.transaction).toBe(reference(order.transaction));
  }
  if (raw.subscription) {
    expect(parsed.subscriptionId).toBe(reference(raw.subscription));
    expect(parsed.subscription).toEqual(subscriptionObject.parse(raw.subscription));
    subscription(raw.subscription as Raw);
  }
}

describe('recorded Creem test-mode answers', () => {
  it('rejects a blank checkout id before the payment can store it', async () => {
    const client = new CreemPayments(
      { apiBase: 'https://example.test', apiKey: 'test', webhookSecret: 'test' },
      async () => Response.json({ id: '  ', checkout_url: 'https://example.test/buy' }),
    );
    await expect(
      client.createCheckout({
        requestId: 'req',
        productId: 'prod',
        amountMinor: 3900,
        planKey: 'couple_full',
        interval: 'once',
        currency: 'USD',
        successUrl: 'http://localhost',
        metadata: {},
      }),
    ).rejects.toThrow('no checkout');
  });

  it('includes all 40 captures', () => expect(samples).toHaveLength(40));
  it.each(samples)('keeps the billing facts in %s', async (name) => {
    const raw = JSON.parse(readFileSync(new URL(name, directory), 'utf8')) as Raw;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(raw))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    const client = new CreemPayments(
      { apiBase: 'https://example.test', apiKey: 'test', webhookSecret: 'test' },
      fetcher,
    );
    if (name.startsWith('checkout-')) {
      checkout(raw);
      if (raw.checkout_url) {
        const session = await client.createCheckout({
          requestId: String(raw.request_id),
          productId: String(raw.product),
          amountMinor: 3900,
          planKey: 'couple_full',
          interval: 'once',
          currency: 'USD',
          successUrl: 'http://localhost',
          metadata: {},
        });
        expect(session).toEqual({ checkoutId: raw.id, url: raw.checkout_url });
      }
    } else if (name.startsWith('product-')) product(raw);
    else if (name.startsWith('subscription-')) subscription(raw);
    else if (name.includes('-search')) {
      const studios = name.startsWith('subscriptions-');
      const rows = studios
        ? await client.listSubscriptions()
        : ((await client.transactionPage({ status: 'refunded' }, 1)) as { items: Raw[] }).items;
      expect(rows).toEqual(raw.items);
      expect(fetcher).toHaveBeenCalledTimes(studios && (raw.pagination as Raw).next_page ? 2 : 1);
      for (const row of rows) (studios ? subscription : transaction)(row);
    } else if (name.startsWith('refund-')) {
      // The API acknowledges a pending request. It is not a refund.created event.
      const ack = reversalObject.parse(raw);
      expect(ack).toMatchObject(raw);
      expect(ack.transaction).toBeUndefined();
      expect(ack.refund_amount).toBeUndefined();
    } else if (name === 'customer-portal.json') {
      expect(await client.customerPortalUrl('customer')).toBe(raw.customer_portal_link);
    } else throw new Error('Unhandled capture: ' + name);
  });
});
