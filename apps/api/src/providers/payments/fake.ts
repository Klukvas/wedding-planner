import { randomUUID } from 'node:crypto';
import { AppError } from '@wp/core/errors';
import type { Redis } from 'ioredis';
import { parseSignedEvent, signBody, SIGNATURE_HEADER } from './signature.js';
import type {
  CheckoutRequest,
  CheckoutSession,
  PaymentProvider,
  ProviderEvent,
} from './payments.js';

const TTL_SECONDS = 86_400;
const key = (checkoutId: string) => `fake-checkout:${checkoutId}`;

export interface SignedWebhook {
  rawBody: Buffer;
  headers: Record<string, string>;
}

/**
 * Behaves like the real provider without money: checkouts live in Redis, a local page
 * completes them, and the outcome arrives as a signed webhook.
 */
export class FakePayments implements PaymentProvider {
  readonly name = 'fake';

  constructor(
    private readonly redis: Redis,
    private readonly webhookSecret: string,
    private readonly webOrigin: string,
  ) {}

  async createCheckout(request: CheckoutRequest): Promise<CheckoutSession> {
    const checkoutId = `ch_fake_${randomUUID()}`;
    await this.redis.set(key(checkoutId), JSON.stringify(request), 'EX', TTL_SECONDS);
    return { checkoutId, url: `${this.webOrigin}/app/checkout/${checkoutId}` };
  }

  async findCheckout(checkoutId: string): Promise<CheckoutRequest> {
    const stored = await this.redis.get(key(checkoutId));
    if (!stored) throw new AppError('not_found');
    return JSON.parse(stored) as CheckoutRequest;
  }

  sign(eventType: string, object: Record<string, unknown>, eventId?: string): SignedWebhook {
    const rawBody = Buffer.from(
      JSON.stringify({
        id: eventId ?? `evt_fake_${randomUUID()}`,
        eventType,
        created_at: Date.now(),
        object,
      }),
    );
    return { rawBody, headers: { [SIGNATURE_HEADER]: signBody(rawBody, this.webhookSecret) } };
  }

  /** The webhook the provider would send after a successful payment. */
  async completeCheckout(checkoutId: string): Promise<SignedWebhook> {
    const request = await this.findCheckout(checkoutId);
    const now = new Date();
    const end = new Date(now);
    if (request.interval === 'year') end.setUTCFullYear(end.getUTCFullYear() + 1);
    else end.setUTCMonth(end.getUTCMonth() + 1);
    const customer = { id: `cus_fake_${request.requestId}`, email: request.customerEmail };
    const subscription =
      request.interval === 'once'
        ? undefined
        : {
            id: `sub_fake_${request.requestId}`,
            product: request.productId,
            customer: customer.id,
            status: 'active',
            current_period_start_date: now.toISOString(),
            current_period_end_date: end.toISOString(),
            metadata: request.metadata,
          };
    // The event id depends only on the checkout, so completing twice is one event.
    return this.sign(
      'checkout.completed',
      {
        id: checkoutId,
        request_id: request.requestId,
        status: 'completed',
        product: { id: request.productId },
        customer,
        subscription,
        metadata: request.metadata,
      },
      `evt_fake_completed_${checkoutId}`,
    );
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, unknown>): ProviderEvent {
    return parseSignedEvent(rawBody, headers, this.webhookSecret);
  }

  async cancelSubscription(): Promise<void> {}

  async customerPortalUrl(): Promise<string> {
    return `${this.webOrigin}/app`;
  }

  async listSubscriptions(): Promise<Record<string, unknown>[]> {
    return [];
  }

  async listTransactions(): Promise<Record<string, unknown>[]> {
    return [];
  }
}
