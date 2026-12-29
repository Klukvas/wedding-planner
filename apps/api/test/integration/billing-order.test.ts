/** Provider events arrive late, twice and out of order; where they end must not depend on it. */
import type { CheckoutDto, StudioBillingDto } from '@wp/core/contracts/billing';
import type { AccountPrivacyDto } from '@wp/core/contracts/privacy';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Plans } from '../../src/infra/plans.js';
import { subscriptionIsActive } from '../../src/modules/billing/effects.js';
import { Reconciliation } from '../../src/modules/billing/reconcile.js';
import type { FakePayments, SignedWebhook } from '../../src/providers/payments/fake.js';
import { PAYMENTS, type PaymentProvider } from '../../src/providers/payments/payments.js';
import { couple, ok } from './fixtures.js';
import { startTestApp, type Reply, type TestApp } from './harness.js';
import { studio, type Studio } from './studio-fixtures.js';

let t: TestApp;
let fake: FakePayments;
beforeAll(async () => {
  t = await startTestApp();
  fake = t.app.get<FakePayments>(PAYMENTS);
});
afterAll(() => t.close());
afterEach(() => void vi.restoreAllMocks());

const DAY = 86_400_000;

const send = async ({ rawBody, headers }: SignedWebhook) => {
  await ok(
    t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
      ...headers,
      'content-type': 'application/json',
    }) as Promise<Reply>,
  );
};

const paymentOf = (requestId: string) => t.db.payment.findUniqueOrThrow({ where: { requestId } });
const checkouts = new Map<string, Record<string, unknown>>();

/** The events the provider can send about one purchase; `second` places them in its history. */
async function eventsOf(requestId: string, studioId?: string) {
  const payment = await paymentOf(requestId);
  const base = Date.now() - 60_000;
  const at = (second: number) => new Date(base + second * 1000);
  const order = {
    id: `ord_${requestId}`,
    transaction: `tran_${requestId}`,
    currency: payment.currency,
  };
  // The original events omit the transaction. Only a checkout read identifies it.
  const id = payment.providerCheckoutId!;
  checkouts.set(id, { id, status: 'completed', order });
  vi.spyOn(fake, 'getCheckout').mockImplementation(async (key) => checkouts.get(key) ?? null);
  const subscription = studioId
    ? {
        id: `sub_${requestId}`,
        mode: 'test',
        customer: `cust_${requestId}`,
        last_transaction_id: order.transaction,
        updated_at: new Date(base - DAY).toISOString(),
        product: payment.providerProductId,
        status: 'active',
        current_period_end_date: new Date(base + 30 * DAY).toISOString(),
        metadata: { requestId, studioId },
      }
    : undefined;
  const event = (type: string, object: object, second: number, tag = type) =>
    fake.sign(type, object, `evt_${tag}_${requestId}`, at(second));
  /** `sub` replaces the expanded subscription, for one sent as its id alone. */
  const completed = (
    money: object,
    second = 0,
    tag = 'completed',
    sub: object | string | undefined = subscription,
  ) =>
    event(
      'checkout.completed',
      {
        id: payment.providerCheckoutId,
        request_id: requestId,
        status: 'completed',
        product: { id: payment.providerProductId },
        order: { id: order.id, currency: order.currency, ...money },
        subscription: sub,
        metadata: { requestId },
      },
      second,
      tag,
    );
  const full = { amount: payment.amountMinor };
  return {
    subscription,
    returned: {
      id: order.transaction,
      order: order.id,
      status: 'refunded',
      customer: subscription?.customer,
      amount_paid: payment.amountMinor,
      refunded_amount: payment.amountMinor,
      amount: payment.amountMinor,
      subscription: subscription?.id,
    },
    amountMinor: payment.amountMinor,
    completed,
    full,
    discounted: { ...full, discount_amount: 5000 },
    ofSubscription: (name: string, second: number, status = name) =>
      event(`subscription.${name}`, { ...subscription, status }, second),
    refund: (second: number) =>
      event(
        'refund.created',
        {
          id: `ref_${requestId}`,
          refund_amount: payment.amountMinor,
          refund_currency: payment.currency,
          order: order.id,
          checkout: { id: payment.providerCheckoutId, request_id: requestId },
        },
        second,
      ),
  };
}

let serial = 0;
async function studioPurchase() {
  const s = await studio(t, null);
  const { requestId } = await ok(
    s.client.post<CheckoutDto>(`${s.base}/billing/checkout`, { planKey: 'studio_start' }),
    201,
  );
  return { s, requestId, events: await eventsOf(requestId, s.studioId) };
}
async function couplePurchase() {
  serial += 1;
  const f = await couple(t, `order${serial}@example.test`);
  const { requestId } = await ok(f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {}), 201);
  return { f, requestId, events: await eventsOf(requestId) };
}

const active = async (s: Studio) =>
  (await ok(s.client.get<StudioBillingDto>(`${s.base}/billing`))).subscription?.active ?? false;
const blockers = async (s: Studio) =>
  (await ok(s.client.get<AccountPrivacyDto>('/privacy/account'))).blockers.map((b) => b.reason);
const reconcile = () => t.app.get(Reconciliation).run(new Date());

describe('events out of order', () => {
  it('retries a refused cancellation and blocks deletion until it went through', async () => {
    const { s, requestId, events } = await studioPurchase();
    await send(events.completed(events.discounted));
    const cancel = vi.spyOn(fake, 'cancelSubscription').mockRejectedValue(new Error('down'));
    vi.spyOn(fake, 'transactions').mockResolvedValue([events.returned]);
    await send(events.refund(5));
    expect(await blockers(s)).toEqual(['subscription']);
    // A late event of the provider settles nothing.
    await send(events.ofSubscription('paid', 2, 'active'));
    expect(await blockers(s)).toEqual(['subscription']);

    cancel.mockReset().mockResolvedValue();
    vi.spyOn(fake, 'listSubscriptions').mockResolvedValue([events.subscription!]);
    await reconcile();
    expect(cancel).toHaveBeenCalledWith(events.subscription!.id);
    expect(await blockers(s)).toEqual([]);
    expect((await paymentOf(requestId)).status).toBe('refunded');
  });

  it('takes the plan back from a scheduled cancellation that came before the payment', async () => {
    const { s, events } = await studioPurchase();
    await send(events.ofSubscription('active', 1));
    await send(events.ofSubscription('scheduled_cancel', 2));
    await send(events.completed(events.discounted));
    expect(await active(s)).toBe(false);
  });

  it.each([
    ['after', true],
    ['before', false],
  ])('judges the money of a refunded purchase, the subscription %s it', async (_when, early) => {
    const { s, requestId, events } = await studioPurchase();
    const cancel = vi.spyOn(fake, 'cancelSubscription').mockResolvedValue();
    if (!early) await send(events.ofSubscription('active', 1));
    await send(events.refund(5));
    expect((await paymentOf(requestId)).status).toBe('pending');
    await send(events.completed(events.discounted));
    if (early) await send(events.ofSubscription('active', 1));
    expect((await paymentOf(requestId)).status).toBe('held');
    vi.spyOn(fake, 'transactions').mockResolvedValue([events.returned]);
    await reconcile();
    expect(await active(s)).toBe(false);
    expect(await paymentOf(requestId)).toMatchObject({
      status: 'refunded',
      refundDue: 'underpaid',
    });
    expect(cancel).toHaveBeenCalledWith(events.subscription!.id);
  });

  it('holds a subscription that came first when the checkout names it by its id alone', async () => {
    const { s, requestId, events } = await studioPurchase();
    const { id } = events.subscription!;
    await send(events.ofSubscription('active', 1));
    expect(await active(s)).toBe(true);
    await send(events.completed(events.discounted, 2, 'completed', id));
    expect(await active(s)).toBe(false);
    expect(
      await t.db.studioSubscription.findFirstOrThrow({ where: { providerSubscriptionId: id } }),
    ).toMatchObject({ status: 'incomplete', paymentHeld: true, purchaseRequestId: requestId });
  });

  it('finds a second subscription named by its id alone surplus', async () => {
    const { s, events } = await studioPurchase();
    const { requestId } = await ok(
      s.client.post<CheckoutDto>(`${s.base}/billing/checkout`, {
        planKey: 'studio_pro',
        replace: true,
      }),
      201,
    );
    const second = await eventsOf(requestId, s.studioId);
    await send(events.completed(events.full));
    await send(second.ofSubscription('active', 1));
    await send(second.completed(second.full, 2, 'completed', second.subscription!.id));
    expect(await paymentOf(requestId)).toMatchObject({ status: 'paid', refundDue: 'duplicate' });
  });

  it('starts the plan when a hold is lifted by an older event', async () => {
    const { s, events } = await studioPurchase();
    await send(events.completed({}));
    await send(events.ofSubscription('paid', 9, 'active'));
    expect(await active(s)).toBe(false);
    await send(events.completed(events.full, 1, 'resent'));
    expect(await active(s)).toBe(true);
  });
});

type Events = Awaited<ReturnType<typeof eventsOf>>;
interface Story {
  name: string;
  /** In the order they happened. */
  events: (e: Events) => SignedWebhook[];
  /** The event after which no plan may be granted, whatever still arrives. */
  judging?: number;
  refunded?: boolean;
  finally?: string;
}

const subscribed = (e: Events) => [
  e.ofSubscription('active', 1),
  e.ofSubscription('paid', 2, 'active'),
];
const cancelled = (e: Events) => [
  e.ofSubscription('scheduled_cancel', 6),
  e.ofSubscription('canceled', 7),
];

const STUDIO_STORIES: Story[] = [
  { name: 'paid', events: (e) => [e.completed(e.full), ...subscribed(e)] },
  { name: 'underpaid', events: (e) => [e.completed(e.discounted), ...subscribed(e)], judging: 0 },
  {
    name: 'refunded',
    events: (e) => [e.completed(e.full), ...subscribed(e), e.refund(5)],
    refunded: true,
  },
  {
    name: 'underpaid, refunded',
    events: (e) => [e.completed(e.discounted), ...subscribed(e), e.refund(5)],
    judging: 0,
    refunded: true,
  },
  {
    name: 'cancelled',
    events: (e) => [e.completed(e.full), ...subscribed(e), ...cancelled(e)],
    finally: 'canceled',
  },
  {
    name: 'underpaid, cancelled',
    events: (e) => [e.completed(e.discounted), ...subscribed(e), ...cancelled(e)],
    judging: 0,
    finally: 'canceled',
  },
  {
    name: 'underpaid, running out',
    events: (e) => [e.completed(e.discounted), ...subscribed(e), cancelled(e)[0]!],
    judging: 0,
    finally: 'scheduled_cancel',
  },
  {
    name: 'held, then paid in full',
    events: (e) => [e.completed({}), ...subscribed(e), e.completed(e.full, 3, 'resent')],
  },
];
const COUPLE_STORIES: Story[] = [
  { name: 'paid', events: (e) => [e.completed(e.full)] },
  { name: 'underpaid', events: (e) => [e.completed(e.discounted)], judging: 0 },
  {
    name: 'refunded',
    events: (e) => [e.completed(e.full), e.refund(5)],
    refunded: true,
  },
  {
    name: 'underpaid, refunded',
    events: (e) => [e.completed(e.discounted), e.refund(5)],
    judging: 0,
    refunded: true,
  },
];

/** mulberry32: the same orders on every run. */
function random(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return (((x ^ (x >>> 14)) >>> 0) % below) >>> 0;
  };
}

/** Every event once or twice, shuffled. */
function delivery(count: number, seed: number): number[] {
  const pick = random(seed);
  const order = Array.from({ length: count }, (_, i) => i).flatMap((i) =>
    pick(3) === 0 ? [i, i] : [i],
  );
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = pick(i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

async function play(story: Story, audience: 'studio' | 'couple', seed?: number) {
  const purchase = audience === 'studio' ? await studioPurchase() : await couplePurchase();
  const { requestId, events } = purchase;
  const webhooks = story.events(events);
  const order = seed === undefined ? webhooks.map((_, i) => i) : delivery(webhooks.length, seed);

  let stopped = false;
  vi.spyOn(fake, 'cancelSubscription').mockImplementation(async () => void (stopped = true));
  const granted = async () => {
    if ('s' in purchase) {
      const rows = await t.db.studioSubscription.findMany({
        where: { studioId: purchase.s.studioId },
      });
      return rows.some((row) => subscriptionIsActive(row));
    }
    return (await t.app.get(Plans).forWedding(purchase.f.weddingId)).source === 'purchase';
  };

  vi.spyOn(fake, 'transactions').mockResolvedValue(story.refunded ? [events.returned] : []);
  let ended = false;
  if (events.subscription) {
    const provider = t.app.get<PaymentProvider>(PAYMENTS);
    vi.spyOn(provider, 'getSubscription').mockResolvedValue(events.subscription);
    vi.spyOn(provider, 'cancelImmediately').mockImplementation(async () => {
      ended = true;
      return { ...events.subscription, status: 'canceled' };
    });
  }
  const early: number[] = [];
  for (const [step, index] of order.entries()) {
    await send(webhooks[index]!);
    const judged = story.judging !== undefined && order.slice(0, step + 1).includes(story.judging);
    if (judged && (await granted())) early.push(step);
  }

  const truth = events.subscription && {
    ...events.subscription,
    status: story.finally ?? (ended ? 'canceled' : stopped ? 'scheduled_cancel' : 'active'),
  };
  vi.spyOn(fake, 'listSubscriptions').mockResolvedValue(truth ? [truth] : []);
  await reconcile();

  const payment = await paymentOf(requestId);
  if (story.refunded) {
    expect(payment.status).toBe('refunded');
    expect(await granted()).toBe(false);
  }
  const rows =
    'studioId' in payment && payment.studioId
      ? await t.db.studioSubscription.findMany({ where: { studioId: payment.studioId } })
      : [];
  return {
    order,
    early,
    state: {
      payment: [payment.status, payment.refundDue, payment.paidAt !== null],
      subscriptions: rows.map((r) => [r.status, r.paymentHeld, r.planKey]),
      granted: await granted(),
    },
  };
}

const SEEDS = [11, 23, 37, 41];

describe('the same events in any order', () => {
  it('end in the same state', { timeout: 60_000 }, async () => {
    const differing: string[] = [];
    const stories = [
      ...STUDIO_STORIES.map((story) => ['studio', story] as const),
      ...COUPLE_STORIES.map((story) => ['couple', story] as const),
    ];
    for (const [n, [audience, story]] of stories.entries()) {
      const natural = await play(story, audience);
      expect(natural.early, `${audience} ${story.name}, natural order`).toEqual([]);
      for (const seed of SEEDS) {
        const mixed = await play(story, audience, seed * 100 + n);
        if (mixed.early.length > 0) {
          differing.push(
            `${audience} ${story.name} [${mixed.order.join()}]: granted at ${mixed.early.join()}`,
          );
        }
        if (JSON.stringify(mixed.state) !== JSON.stringify(natural.state)) {
          differing.push(
            `${audience} ${story.name} [${mixed.order.join()}]: ` +
              `${JSON.stringify(mixed.state)} != ${JSON.stringify(natural.state)}`,
          );
        }
      }
    }
    expect(differing).toEqual([]);
  });
});
