/**
 * An event from the other mode (test or live) changes nothing: test cards must never buy a
 * live plan. It is kept apart for the operator, so a copy delivered after a fix still counts.
 */
import { randomUUID } from 'node:crypto';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import type { Logger } from '../../src/common/logger.js';
import { LOGGER, REPORTER } from '../../src/infra/tokens.js';
import type { FakePayments } from '../../src/providers/payments/fake.js';
import { PAYMENTS } from '../../src/providers/payments/payments.js';
import { SIGNATURE_HEADER, signBody } from '../../src/providers/payments/signature.js';
import type { ErrorReporter } from '../../src/providers/sentry.js';
import { couple, ok } from './fixtures.js';
import { startTestApp, type Reply, type TestApp } from './harness.js';

const SECRET = 'whsec_mode_example';
const PRICE = 3900;

let t: TestApp;
let alerts: MockInstance<ErrorReporter['capture']>;
let warnings: MockInstance<Logger['warn']>;
beforeAll(async () => {
  t = await startTestApp({
    env: {
      PAYMENTS_DRIVER: 'creem',
      CREEM_API_KEY: 'creem_test_example',
      CREEM_WEBHOOK_SECRET: SECRET,
      // A test address that nothing listens on: nothing here may reach the real provider.
      CREEM_API_BASE: 'http://127.0.0.1:9/v1',
    },
  });
  alerts = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
  warnings = vi.spyOn(t.app.get<Logger>(LOGGER), 'warn');
});
afterAll(() => t.close());
afterEach(() => {
  alerts.mockClear();
  warnings.mockClear();
});

const raised = () => alerts.mock.calls.map(([error]) => (error as Error).message);

async function deliver(app: TestApp, path: string, rawBody: string, headers: object) {
  const reply = app.client({ origin: null }).request('POST', path, rawBody, {
    ...headers,
    'content-type': 'application/json',
  }) as Promise<Reply<{ status: string }>>;
  return (await ok(reply)).status;
}

/** Signs an event the way Creem does, with the configured webhook secret. */
const send = (eventId: string, object: Record<string, unknown>) => {
  const rawBody = JSON.stringify({
    id: eventId,
    eventType: 'checkout.completed',
    created_at: Date.now(),
    object,
  });
  return deliver(t, '/billing/webhooks/creem', rawBody, {
    [SIGNATURE_HEADER]: signBody(rawBody, SECRET),
  });
};

let serial = 0;
/** A pending Creem purchase and the checkout.completed event that would pay it. */
async function purchase(mode?: unknown) {
  serial += 1;
  const f = await couple(t, `mode${serial}@example.test`);
  const requestId = randomUUID();
  const checkoutId = `ch_mode_${requestId}`;
  const product = `prod_mode_${serial}`;
  await t.db.payment.create({
    data: {
      weddingId: f.weddingId,
      userId: f.userId,
      planKey: 'couple_full',
      interval: 'once',
      currency: 'USD',
      amountMinor: PRICE,
      provider: 'creem',
      providerProductId: product,
      requestId,
      providerCheckoutId: checkoutId,
    },
  });
  const object: Record<string, unknown> = {
    id: checkoutId,
    request_id: requestId,
    status: 'completed',
    product: { id: product },
    order: { id: `ord_${requestId}`, amount: PRICE, currency: 'USD', status: 'paid' },
    customer: { id: `cus_${requestId}`, email: `buyer${serial}@example.com` },
    metadata: { requestId },
    ...(mode === undefined ? {} : { mode }),
  };
  const payment = () => t.db.payment.findUniqueOrThrow({ where: { requestId } });
  return { object, payment };
}

const eventRow = (eventId: string) =>
  t.db.webhookEvent.findUnique({
    where: { provider_eventId: { provider: 'creem', eventId } },
  });

describe('the payment mode of an event', () => {
  it('processes a test event under the test API', async () => {
    const { object, payment } = await purchase('test');
    const eventId = `evt_${randomUUID()}`;
    expect(await send(eventId, object)).toBe('processed');
    expect((await payment()).status).toBe('paid');
    expect((await eventRow(eventId))?.processedAt).not.toBeNull();
    // A repeat stays a duplicate.
    expect(await send(eventId, object)).toBe('duplicate');
  });

  it('accepts the sandbox and local values of the test mode', async () => {
    for (const mode of ['sandbox', 'local']) {
      const { object, payment } = await purchase(mode);
      expect(await send(`evt_${randomUUID()}`, object)).toBe('processed');
      expect((await payment()).status).toBe('paid');
    }
  });

  it('rejects a live event, keeps it apart and alerts once', async () => {
    const { object, payment } = await purchase('prod');
    const eventId = `evt_${randomUUID()}`;
    expect(await send(eventId, object)).toBe('rejected');
    expect(await send(eventId, object)).toBe('rejected');

    expect((await payment()).status).toBe('pending');
    expect(await eventRow(eventId)).toBeNull();
    const kept = await eventRow(`rejected:${eventId}`);
    expect(kept).toMatchObject({ eventType: 'checkout.completed', processedAt: null });
    expect(JSON.stringify(kept?.payload)).not.toContain('@example.com');
    expect(raised()).toEqual([
      `Payment event ${eventId} (checkout.completed) rejected: mode "prod", expected test`,
    ]);

    // Once the settings match, the same event delivered again counts.
    expect(await send(eventId, { ...object, mode: 'test' })).toBe('processed');
    expect((await payment()).status).toBe('paid');
  });

  it.each<unknown>(['live', 'staging', 7])(
    'rejects an unknown or foreign mode (%j)',
    async (mode) => {
      const { object, payment } = await purchase(mode);
      expect(await send(`evt_${randomUUID()}`, object)).toBe('rejected');
      expect((await payment()).status).toBe('pending');
      expect(raised()).toHaveLength(1);
    },
  );

  it('processes an event without a mode and only warns', async () => {
    const { object, payment } = await purchase();
    const eventId = `evt_${randomUUID()}`;
    expect(await send(eventId, object)).toBe('processed');
    expect((await payment()).status).toBe('paid');
    expect(raised()).toEqual([]);
    expect(warnings).toHaveBeenCalledWith(
      { eventId, eventType: 'checkout.completed' },
      'Payment event has no mode',
    );
  });
});

describe('the fake provider', () => {
  it('is a test one and refuses a live event', async () => {
    const app = await startTestApp();
    try {
      const fake = app.app.get<FakePayments>(PAYMENTS);
      const send = (object: object, eventId: string) => {
        const { rawBody, headers } = fake.sign('refund.created', object, eventId);
        return deliver(app, '/billing/webhooks/fake', rawBody.toString(), headers);
      };
      const eventId = `evt_${randomUUID()}`;
      expect(await send({ id: `ref_${eventId}`, mode: 'prod' }, eventId)).toBe('rejected');
      expect(
        await app.db.webhookEvent.findUnique({
          where: { provider_eventId: { provider: 'fake', eventId: `rejected:${eventId}` } },
        }),
      ).toMatchObject({ processedAt: null });
      // Signed without a mode of its own, a fake event says it is a test one.
      expect(JSON.parse(fake.sign('refund.created', {}).rawBody.toString()).object.mode).toBe(
        'test',
      );
    } finally {
      await app.close();
    }
  });
});
