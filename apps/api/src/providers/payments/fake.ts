import { randomUUID } from 'node:crypto';
import type { PriceCurrency, PlanKey, BillingInterval } from '@wp/config/plans';
import { AppError } from '@wp/core/errors';
import type { Redis } from 'ioredis';
import { parseSignedEvent, signBody, SIGNATURE_HEADER } from './signature.js';
import type {
  CheckoutRequest,
  CheckoutSession,
  PaymentProvider,
  ProviderEvent,
} from './payments.js';

const CHECKOUT_SECONDS = 86_400;
const STATE_SECONDS = 90 * 86_400;
const checkoutKey = (checkoutId: string) => `fake-checkout:${checkoutId}`;
const requestKey = (requestId: string) => `fake-request:${requestId}`;
const SUBSCRIPTIONS = 'fake-subscriptions';
const TRANSACTIONS = 'fake-transactions';

interface FakeTransaction {
  id: string;
  order: string;
  status: string;
  amount: number;
  amount_paid: number;
  /** Everything refunded so far, never more than was paid. */
  refunded_amount: number;
  currency: string;
}

export interface SignedWebhook {
  rawBody: Buffer;
  headers: Record<string, string>;
}

export interface FakeEmit {
  type: string;
  requestId: string;
  eventId?: string;
  occurredAt?: Date;
  planKey?: PlanKey;
  refundAmountMinor?: number;
}

/** The stand-in product id of a price the provider dashboard would otherwise define. */
export const fakeProductId = (planKey: string, currency: string, interval: string) =>
  `prod_fake.${planKey}.${currency}.${interval}`;

export function parseFakeProductId(
  productId: string,
): { planKey: PlanKey; currency: PriceCurrency; interval: BillingInterval } | null {
  const [prefix, planKey, currency, interval] = productId.split('.');
  if (prefix !== 'prod_fake' || !planKey || !currency || !interval) return null;
  return {
    planKey: planKey as PlanKey,
    currency: currency as PriceCurrency,
    interval: interval as BillingInterval,
  };
}

interface StoredCheckout extends CheckoutRequest {
  checkoutId: string;
}

interface FakeSubscription {
  id: string;
  product: string;
  customer: string;
  status: string;
  current_period_start_date: string;
  current_period_end_date: string;
  canceled_at?: string;
  metadata: Record<string, string>;
  /** Time of the newest event reflected here. */
  updated_at: number;
}

const STATUS_OF: Record<string, string> = {
  'subscription.active': 'active',
  'subscription.paid': 'active',
  'subscription.canceled': 'canceled',
  'subscription.scheduled_cancel': 'scheduled_cancel',
  'subscription.past_due': 'past_due',
  'subscription.unpaid': 'unpaid',
  'subscription.expired': 'expired',
  'subscription.trialing': 'trialing',
  'subscription.paused': 'paused',
};

const addInterval = (from: Date, interval: BillingInterval) => {
  const end = new Date(from);
  if (interval === 'year') end.setUTCFullYear(end.getUTCFullYear() + 1);
  else end.setUTCMonth(end.getUTCMonth() + 1);
  return end;
};

/**
 * Behaves like the real provider without money: checkouts live in Redis, a local page
 * completes them, and every outcome arrives as a signed webhook.
 */
export class FakePayments implements PaymentProvider {
  readonly name = 'fake';
  readonly mode = 'test';
  private listener: ((webhook: SignedWebhook) => Promise<unknown>) | undefined;

  constructor(
    private readonly redis: Redis,
    private readonly webhookSecret: string,
    private readonly webOrigin: string,
  ) {}

  /** Where events that no caller asked for, such as after a cancellation, are delivered. */
  onEvent(listener: (webhook: SignedWebhook) => Promise<unknown>): void {
    this.listener = listener;
  }

  async createCheckout(request: CheckoutRequest): Promise<CheckoutSession> {
    const checkoutId = `ch_fake_${randomUUID()}`;
    const stored: StoredCheckout = { ...request, checkoutId };
    await this.redis.set(checkoutKey(checkoutId), JSON.stringify(stored), 'EX', CHECKOUT_SECONDS);
    await this.redis.set(requestKey(request.requestId), checkoutId, 'EX', CHECKOUT_SECONDS);
    return { checkoutId, url: `${this.webOrigin}/app/checkout/${checkoutId}` };
  }

  async findCheckout(checkoutId: string): Promise<StoredCheckout> {
    const stored = await this.redis.get(checkoutKey(checkoutId));
    if (!stored) throw new AppError('not_found');
    return JSON.parse(stored) as StoredCheckout;
  }

  async findByRequest(requestId: string): Promise<StoredCheckout> {
    const checkoutId = await this.redis.get(requestKey(requestId));
    if (!checkoutId) throw new AppError('not_found');
    return this.findCheckout(checkoutId);
  }

  /** Signs an event; its object says it is a test one unless it names a `mode` itself. */
  sign(
    eventType: string,
    object: object,
    eventId?: string,
    occurredAt: Date = new Date(),
  ): SignedWebhook {
    const rawBody = Buffer.from(
      JSON.stringify({
        id: eventId ?? `evt_fake_${randomUUID()}`,
        eventType,
        created_at: occurredAt.getTime(),
        object: 'mode' in object ? object : { ...object, mode: 'test' },
      }),
    );
    return { rawBody, headers: { [SIGNATURE_HEADER]: signBody(rawBody, this.webhookSecret) } };
  }

  /** The webhook the provider would send after a successful payment. */
  completeCheckout(checkoutId: string): Promise<SignedWebhook> {
    return this.completion(checkoutId);
  }

  private async completion(
    checkoutId: string,
    eventId?: string,
    occurredAt: Date = new Date(),
  ): Promise<SignedWebhook> {
    const request = await this.findCheckout(checkoutId);
    const customer = { id: `cus_fake_${request.requestId}`, email: request.customerEmail };
    const order = {
      id: `ord_fake_${request.requestId}`,
      customer: customer.id,
      product: request.productId,
      amount: request.amountMinor,
      currency: request.currency,
      status: 'paid',
    };
    let subscription: FakeSubscription | undefined;
    if (request.interval !== 'once') {
      const id = `sub_fake_${request.requestId}`;
      subscription = (await this.subscription(id)) ?? {
        id,
        product: request.productId,
        customer: customer.id,
        status: 'active',
        current_period_start_date: occurredAt.toISOString(),
        current_period_end_date: addInterval(occurredAt, request.interval).toISOString(),
        metadata: request.metadata,
        updated_at: occurredAt.getTime(),
      };
      await this.saveSubscription(subscription);
    }
    const checkout = {
      id: checkoutId,
      request_id: request.requestId,
      status: 'completed',
      product: { id: request.productId },
      order,
      customer,
      subscription,
      metadata: request.metadata,
    };
    await this.redis.set(
      `fake-completed:${checkoutId}`,
      JSON.stringify(checkout),
      'EX',
      STATE_SECONDS,
    );
    const paid = await this.redis.hget(TRANSACTIONS, order.id);
    if (!paid) await this.saveTransaction(request, 'paid', 0);
    // The event id depends only on the checkout, so completing twice is one event.
    return this.sign(
      'checkout.completed',
      checkout,
      eventId ?? `evt_fake_completed_${checkoutId}`,
      occurredAt,
    );
  }

  private async transaction(request: CheckoutRequest): Promise<FakeTransaction | null> {
    const stored = await this.redis.hget(TRANSACTIONS, `ord_fake_${request.requestId}`);
    return stored ? (JSON.parse(stored) as FakeTransaction) : null;
  }

  private async saveTransaction(
    request: CheckoutRequest,
    status: string,
    refunded: number,
  ): Promise<FakeTransaction> {
    const transaction: FakeTransaction = {
      id: `tran_fake_${request.requestId}`,
      order: `ord_fake_${request.requestId}`,
      status,
      amount: request.amountMinor,
      amount_paid: request.amountMinor,
      refunded_amount: refunded,
      currency: request.currency,
    };
    await this.redis.hset(TRANSACTIONS, transaction.order, JSON.stringify(transaction));
    return transaction;
  }

  private async subscription(id: string): Promise<FakeSubscription | null> {
    const stored = await this.redis.hget(SUBSCRIPTIONS, id);
    return stored ? (JSON.parse(stored) as FakeSubscription) : null;
  }

  private async saveSubscription(subscription: FakeSubscription): Promise<void> {
    await this.redis.hset(SUBSCRIPTIONS, subscription.id, JSON.stringify(subscription));
  }

  /**
   * Makes one event about a purchase happen. An `occurredAt` older than the provider's state
   * yields a stale event and leaves the state alone, like a late delivery.
   */
  async emit(input: FakeEmit): Promise<SignedWebhook> {
    const occurredAt = input.occurredAt ?? new Date();
    const request = await this.findByRequest(input.requestId);
    if (input.type === 'checkout.completed') {
      return this.completion(request.checkoutId, input.eventId, occurredAt);
    }
    if (input.type === 'refund.created' || input.type === 'dispute.created') {
      const amount = input.refundAmountMinor ?? request.amountMinor;
      // Like the provider, the transaction keeps a running total of what went back.
      const before = (await this.transaction(request))?.refunded_amount ?? 0;
      const refunded =
        input.type === 'refund.created' ? Math.min(request.amountMinor, before + amount) : before;
      const status =
        input.type === 'dispute.created'
          ? 'chargedBack'
          : refunded >= request.amountMinor
            ? 'refunded'
            : 'partialRefund';
      const transaction = await this.saveTransaction(request, status, refunded);
      const nested = {
        transaction,
        order: { id: transaction.order },
        checkout: { id: request.checkoutId, request_id: request.requestId },
        metadata: request.metadata,
      };
      return this.sign(
        input.type,
        input.type === 'refund.created'
          ? {
              id: `ref_fake_${randomUUID()}`,
              status: 'succeeded',
              refund_amount: amount,
              refund_currency: request.currency,
              ...nested,
            }
          : { id: `disp_fake_${randomUUID()}`, amount, currency: request.currency, ...nested },
        input.eventId,
        occurredAt,
      );
    }
    const current = await this.subscription(`sub_fake_${request.requestId}`);
    if (!current) throw new AppError('not_found');
    const next: FakeSubscription = {
      ...current,
      status: STATUS_OF[input.type] ?? current.status,
      updated_at: occurredAt.getTime(),
    };
    if (input.planKey) {
      next.product = fakeProductId(input.planKey, request.currency, request.interval);
    }
    if (input.type === 'subscription.paid') {
      const start = new Date(current.current_period_end_date);
      next.current_period_start_date = start.toISOString();
      next.current_period_end_date = addInterval(start, request.interval).toISOString();
    }
    if (input.type === 'subscription.canceled') next.canceled_at = occurredAt.toISOString();
    if (occurredAt.getTime() >= current.updated_at) await this.saveSubscription(next);
    return this.sign(input.type, next, input.eventId, occurredAt);
  }

  private async deliver(subscriptionId: string, type: string, planProduct?: string) {
    const current = await this.subscription(subscriptionId);
    if (!current) return;
    const occurredAt = new Date();
    const next: FakeSubscription = {
      ...current,
      status: STATUS_OF[type] ?? current.status,
      product: planProduct ?? current.product,
      updated_at: occurredAt.getTime(),
    };
    await this.saveSubscription(next);
    await this.listener?.(this.sign(type, next, undefined, occurredAt));
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, unknown>): ProviderEvent {
    return parseSignedEvent(rawBody, headers, this.webhookSecret);
  }

  cancelSubscription(subscriptionId: string): Promise<void> {
    return this.deliver(subscriptionId, 'subscription.scheduled_cancel');
  }

  changeSubscription(subscriptionId: string, productId: string): Promise<void> {
    return this.deliver(subscriptionId, 'subscription.update', productId);
  }

  async customerPortalUrl(): Promise<string> {
    return `${this.webOrigin}/studio/billing`;
  }

  async getCheckout(checkoutId: string): Promise<Record<string, unknown> | null> {
    const completed = await this.redis.get(`fake-completed:${checkoutId}`);
    if (completed) return JSON.parse(completed) as Record<string, unknown>;
    const pending = await this.redis.get(checkoutKey(checkoutId));
    return pending ? { id: checkoutId, status: 'pending' } : null;
  }

  async listSubscriptions(): Promise<Record<string, unknown>[]> {
    const all = await this.redis.hvals(SUBSCRIPTIONS);
    return all.map((value) => JSON.parse(value) as Record<string, unknown>);
  }

  async listTransactions(limit: number): Promise<Record<string, unknown>[]> {
    const all = await this.redis.hvals(TRANSACTIONS);
    return all.slice(0, limit).map((value) => JSON.parse(value) as Record<string, unknown>);
  }
}
