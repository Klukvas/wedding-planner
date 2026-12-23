/** How much of a payment has gone back, as the provider's events tell it. */
import type { CheckoutDto, WeddingBillingDto } from '@wp/core/contracts/billing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FakePayments } from '../../src/providers/payments/fake.js';
import { PAYMENTS } from '../../src/providers/payments/payments.js';
import { couple, ok, type Fixture } from './fixtures.js';
import { startTestApp, type Reply, type TestApp } from './harness.js';

let t: TestApp;
let fake: FakePayments;
beforeAll(async () => {
  t = await startTestApp();
  fake = t.app.get<FakePayments>(PAYMENTS);
});
afterAll(() => t.close());

/** The seeded price of the Full plan in UAH, and the same with tax added on top. */
const PRICE = 99900;
const CHARGED = 122877;
let serial = 0;

interface Bought {
  f: Fixture;
  requestId: string;
  order: string;
}

const deliver = async (type: string, object: object, eventId?: string) => {
  const { rawBody, headers } = fake.sign(type, object, eventId);
  await ok(
    t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
      ...headers,
      'content-type': 'application/json',
    }) as Promise<Reply>,
  );
};

async function bought(): Promise<Bought> {
  serial += 1;
  const f = await couple(t, `refunds${serial}@example.test`);
  const { requestId } = await ok(f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {}), 201);
  const payment = await t.db.payment.findUniqueOrThrow({ where: { requestId } });
  const order = `ord_${requestId}`;
  await deliver('checkout.completed', {
    id: payment.providerCheckoutId,
    request_id: requestId,
    status: 'completed',
    product: { id: payment.providerProductId },
    order: { id: order, amount: PRICE, amount_paid: CHARGED, tax_amount: 22977, currency: 'UAH' },
    metadata: { requestId },
  });
  return { f, requestId, order };
}

/** `total` is what the transaction says has gone back altogether; `now` is this refund. */
function refund(
  { requestId, order }: Bought,
  { now, total }: { now: number; total?: number },
  eventId?: string,
) {
  serial += 1;
  return deliver(
    'refund.created',
    {
      id: `ref_${serial}`,
      refund_amount: now,
      order,
      metadata: { requestId },
      ...(total === undefined
        ? {}
        : {
            transaction: {
              id: `tran_${requestId}`,
              order,
              status: total >= CHARGED ? 'refunded' : 'partialRefund',
              amount: PRICE,
              amount_paid: CHARGED,
              refunded_amount: total,
            },
          }),
    },
    eventId,
  );
}

const seen = async ({ f }: Bought) => {
  const billing = await ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`));
  const [payment] = billing.payments;
  return { status: payment!.status, refunded: payment!.refunded, plan: billing.plan.key };
};
const sum = (amountMinor: number) => ({ amountMinor, currency: 'UAH' });

describe('the refunded sum', () => {
  it('is nothing until money goes back', async () => {
    expect((await seen(await bought())).refunded).toBeNull();
  });

  it('is shown after a partial refund, and the purchase stays', async () => {
    const b = await bought();
    await refund(b, { now: 30_000, total: 30_000 });
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(30_000), plan: 'couple_full' });
  });

  it('follows the total of the transaction, whatever order the events come in', async () => {
    const b = await bought();
    await refund(b, { now: 20_000, total: 50_000 });
    await refund(b, { now: 30_000, total: 30_000 });
    expect((await seen(b)).refunded).toEqual(sum(50_000));
  });

  it('adds refunds that bring no total, each event once', async () => {
    const b = await bought();
    await refund(b, { now: 10_000 }, `evt_a_${b.requestId}`);
    await refund(b, { now: 10_000 }, `evt_a_${b.requestId}`);
    await refund(b, { now: 5_000 }, `evt_b_${b.requestId}`);
    expect((await seen(b)).refunded).toEqual(sum(15_000));
  });

  it('never exceeds what was paid', async () => {
    const b = await bought();
    await refund(b, { now: 100_000 });
    await refund(b, { now: 100_000 });
    expect((await seen(b)).refunded).toEqual(sum(CHARGED));
  });

  it('is the whole charge, tax included, after a full refund', async () => {
    const b = await bought();
    await refund(b, { now: 30_000, total: 30_000 });
    await refund(b, { now: CHARGED - 30_000, total: CHARGED });
    expect(await seen(b)).toEqual({
      status: 'refunded',
      refunded: sum(CHARGED),
      plan: 'couple_free',
    });
  });

  it('leaves out money returned for another charge', async () => {
    const b = await bought();
    await refund({ ...b, order: `${b.order}_renewal` }, { now: 30_000 });
    expect((await seen(b)).refunded).toBeNull();
  });
});
