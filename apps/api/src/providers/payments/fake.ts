import { randomUUID } from 'node:crypto';
import type { PriceCurrency, PlanKey, BillingInterval } from '@wp/config/plans';
import { AppError } from '@wp/core/errors';
import type { Redis } from 'ioredis';
import { parseSignedEvent, signBody, SIGNATURE_HEADER } from './signature.js';
import type {
  ChargeFilter,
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

// A redelivery can race the original. Save the exact envelope and its effects in one Redis call.
const RECORD_EVENT = `
  local previous = redis.call('HGET', KEYS[1], 'body')
  if previous then
    if redis.call('HGET', KEYS[1], 'purchase') ~= ARGV[3] then return false end
    return previous
  end
  local sub, checkout, expected = ARGV[4], ARGV[6], ARGV[7]
  if expected ~= '' then
    -- A concurrent plan change or renewal invalidates the price difference and sequence.
    local latest = redis.call('HGET', KEYS[3], sub)
    if not latest then return {} end
    if latest ~= expected then return {latest} end
  end

  local order, purchase = 'ord_fake_' .. ARGV[3], 'tran_fake_' .. ARGV[3]
  local function save(charge)
    redis.call('HSET', KEYS[2], charge.id, cjson.encode(charge))
    if charge.id == purchase then redis.call('HDEL', KEYS[2], order) end
  end
  local function refund(charge, amount)
    local given = math.min(amount, charge.amount_paid - charge.refunded_amount)
    charge.refunded_amount = charge.refunded_amount + given
    charge.status = charge.refunded_amount == charge.amount_paid and 'refunded' or 'partialRefund'
    return given
  end

  local remaining = tonumber(ARGV[8])
  if remaining > 0 then
    -- Credit the newest upgrades first, even when a renewal is the last transaction.
    local charges = {}
    local last = cjson.decode(expected).last_transaction_id
    for _, value in ipairs(redis.call('HVALS', KEYS[2])) do
      local charge = cjson.decode(value)
      if charge.order == order and charge.refunded_amount < charge.amount_paid then
        table.insert(charges, charge)
      end
    end
    table.sort(charges, function(a, b)
      if a.id == purchase or b.id == purchase then return b.id == purchase and a.id ~= purchase end
      if (a.sequence or 0) ~= (b.sequence or 0) then return (a.sequence or 0) > (b.sequence or 0) end
      if a.id == last or b.id == last then return a.id == last and b.id ~= last end
      return a.id < b.id
    end)
    for _, charge in ipairs(charges) do
      remaining = remaining - refund(charge, remaining)
      charge.subscription = sub
      save(charge)
      if remaining == 0 then break end
    end
  elseif ARGV[9] ~= '' then
    local charge = cjson.decode(ARGV[9])
    local old = redis.call('HGET', KEYS[2], charge.id)
    if charge.id == purchase and not old then old = redis.call('HGET', KEYS[2], order) end
    if checkout == '' and sub == '' then
      local event = cjson.decode(ARGV[1])
      if old then charge = cjson.decode(old) end
      if event.eventType == 'refund.created' then
        event.object.refund_amount = refund(charge, event.object.refund_amount)
      else charge.status = 'chargedBack' end
      event.object.transaction = charge
      ARGV[1] = cjson.encode(event)
      save(charge)
    elseif not old then save(charge) end
  end
  if sub ~= '' then
    redis.call(checkout == '' and 'HSET' or 'HSETNX', KEYS[3], sub, ARGV[5])
  end
  if checkout ~= '' then redis.call('SET', KEYS[4], checkout, 'EX', ARGV[2]) end
  redis.call('HSET', KEYS[1], 'body', ARGV[1], 'purchase', ARGV[3])
  redis.call('EXPIRE', KEYS[1], ARGV[2])
  return ARGV[1]
`;

interface FakeTransaction {
  id: string;
  created_at?: number;
  sequence?: number;
  order: string;
  subscription?: string;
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
  /** Plan changes adjust the original order. Renewals have their own orders. */
  orderAmountMinor?: number;
  customer: string;
  status: string;
  current_period_start_date: string;
  current_period_end_date: string;
  canceled_at?: string;
  last_transaction_id?: string;
  chargeSequence?: number;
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
  priceOf?: (productId: string) => Promise<{ amountMinor: number; currency: string } | null>;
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
    return this.signed(rawBody);
  }

  private signed(rawBody: Buffer): SignedWebhook {
    return { rawBody, headers: { [SIGNATURE_HEADER]: signBody(rawBody, this.webhookSecret) } };
  }

  /** The webhook the provider would send after a successful payment. */
  completeCheckout(checkoutId: string): Promise<SignedWebhook> {
    return this.completion(checkoutId);
  }

  private async completion(
    checkoutId: string,
    eventId = `evt_fake_completed_${checkoutId}`,
    occurredAt: Date = new Date(),
  ): Promise<SignedWebhook> {
    const request = await this.findCheckout(checkoutId);
    const customer = { id: `cus_fake_${request.requestId}`, email: request.customerEmail };
    const order = {
      id: `ord_fake_${request.requestId}`,
      transaction: `tran_fake_${request.requestId}`,
      customer: customer.id,
      product: request.productId,
      amount: request.amountMinor,
      amount_paid: request.amountMinor,
      currency: request.currency,
      status: 'paid',
    };
    let subscription: FakeSubscription | undefined;
    if (request.interval !== 'once') {
      const id = `sub_fake_${request.requestId}`;
      subscription = (await this.subscription(id)) ?? {
        id,
        product: request.productId,
        orderAmountMinor: request.amountMinor,
        last_transaction_id: order.transaction,
        customer: customer.id,
        status: 'active',
        current_period_start_date: occurredAt.toISOString(),
        current_period_end_date: addInterval(occurredAt, request.interval).toISOString(),
        metadata: request.metadata,
        updated_at: occurredAt.getTime(),
      };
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
    return this.recordEvent(
      request.requestId,
      eventId,
      this.sign('checkout.completed', checkout, eventId, occurredAt),
      {
        checkout,
        sub: subscription,
        charge: this.purchaseCharge(request, 'paid', occurredAt.getTime()),
      },
    );
  }

  private purchaseCharge(
    request: CheckoutRequest,
    status: string,
    createdAt: number,
  ): FakeTransaction {
    return {
      id: `tran_fake_${request.requestId}`,
      created_at: createdAt,
      order: `ord_fake_${request.requestId}`,
      subscription: request.interval === 'once' ? undefined : `sub_fake_${request.requestId}`,
      status,
      amount: request.amountMinor,
      amount_paid: request.amountMinor,
      refunded_amount: 0,
      currency: request.currency,
    };
  }

  private async recordEvent(
    requestId: string,
    eventId: string,
    event: SignedWebhook,
    {
      charge,
      sub,
      checkout,
      expected,
      credit = 0,
      retry,
    }: {
      charge?: FakeTransaction;
      expected?: string;
      credit?: number;
      retry?: (latest: string) => Promise<SignedWebhook>;
      sub?: FakeSubscription;
      checkout?: { id: string };
    },
  ): Promise<SignedWebhook> {
    const body = await this.redis.eval(
      RECORD_EVENT,
      4,
      `fake-event:${eventId}`,
      TRANSACTIONS,
      SUBSCRIPTIONS,
      `fake-completed:${checkout?.id ?? ''}`,
      event.rawBody,
      STATE_SECONDS,
      requestId,
      sub?.id ?? '',
      JSON.stringify(sub ?? null),
      checkout ? JSON.stringify(checkout) : '',
      expected ?? '',
      credit,
      charge ? JSON.stringify(charge) : '',
    );
    if (Array.isArray(body) && retry) {
      if (!body.length) throw new AppError('not_found');
      return retry(body[0]);
    }
    // Event ids are provider-wide. Another buyer cannot redeliver this purchase's envelope.
    if (typeof body !== 'string')
      throw new AppError('conflict', 'Event id belongs to another purchase');
    return this.signed(Buffer.from(body));
  }

  private subscriptionCharge(
    sub: FakeSubscription,
    order: string,
    amount: number,
    currency: string,
  ): FakeTransaction {
    const id = `tran_fake_${randomUUID()}`;
    // Several upgrades may be made in the same millisecond.
    sub.chargeSequence = (sub.chargeSequence ?? 0) + 1;
    sub.last_transaction_id = id;
    return {
      id,
      created_at: sub.updated_at,
      sequence: sub.chargeSequence,
      order,
      subscription: sub.id,
      status: 'paid',
      amount,
      amount_paid: amount,
      refunded_amount: 0,
      currency,
    };
  }

  private async subscription(id: string): Promise<FakeSubscription | null> {
    const stored = await this.redis.hget(SUBSCRIPTIONS, id);
    return stored ? (JSON.parse(stored) as FakeSubscription) : null;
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
    const eventId = input.eventId ?? `evt_fake_${randomUUID()}`;
    if (input.type === 'refund.created' || input.type === 'dispute.created') {
      const amount = input.refundAmountMinor ?? request.amountMinor;
      const transaction = this.purchaseCharge(
        request,
        input.type === 'dispute.created' ? 'chargedBack' : 'partialRefund',
        occurredAt.getTime(),
      );
      const nested = {
        transaction,
        order: { id: transaction.order },
        checkout: { id: request.checkoutId, request_id: request.requestId },
        metadata: request.metadata,
      };
      const event = this.sign(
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
        eventId,
        occurredAt,
      );
      return this.recordEvent(request.requestId, eventId, event, { charge: transaction });
    }
    const current = await this.redis.hget(SUBSCRIPTIONS, `sub_fake_${request.requestId}`);
    if (!current) throw new AppError('not_found');
    const product =
      input.planKey && fakeProductId(input.planKey, request.currency, request.interval);
    return this.subscriptionEvent(current, input.type, eventId, occurredAt, product, request);
  }

  private async subscriptionEvent(
    expected: string,
    type: string,
    eventId: string,
    occurredAt: Date | null,
    product?: string,
    request?: CheckoutRequest,
  ): Promise<SignedWebhook> {
    const current = JSON.parse(expected) as FakeSubscription;
    const at = occurredAt ?? new Date(Math.max(Date.now(), current.updated_at));
    const requestId = current.id.replace(/^sub_fake_/, '');
    // A retry can see an immediate cancellation. Late events can still be replayed.
    if (current.status === 'canceled') {
      const event = this.sign(request ? type : 'subscription.canceled', current, eventId, at);
      return this.recordEvent(requestId, eventId, event, {});
    }
    const next: FakeSubscription = {
      ...current,
      product: product ?? current.product,
      status: STATUS_OF[type] ?? current.status,
      updated_at: at.getTime(),
    };
    if (type === 'subscription.canceled') next.canceled_at = at.toISOString();
    const fresh = next.updated_at >= current.updated_at;
    let charge, credit;
    if (type === 'subscription.paid' && request) {
      const start = new Date(current.current_period_end_date);
      next.current_period_start_date = start.toISOString();
      next.current_period_end_date = addInterval(start, request.interval).toISOString();
      const amount = (await this.priceOf?.(next.product))?.amountMinor ?? request.amountMinor;
      if (fresh)
        charge = this.subscriptionCharge(
          next,
          `ord_fake_${randomUUID()}`,
          amount,
          request.currency,
        );
    } else if (fresh && product) {
      // The stand uses the whole price difference, as for a change on day one.
      const before = current.orderAmountMinor ?? Number(current.metadata.amountMinor);
      const after = await this.priceOf?.(product);
      if (Number.isSafeInteger(before) && after) {
        next.orderAmountMinor = after.amountMinor;
        const difference = after.amountMinor - before;
        if (difference > 0)
          charge = this.subscriptionCharge(
            next,
            `ord_fake_${requestId}`,
            difference,
            after.currency,
          );
        else credit = -difference;
      }
    }
    return this.recordEvent(requestId, eventId, this.sign(type, next, eventId, at), {
      charge,
      credit,
      sub: fresh ? next : undefined,
      expected: fresh ? expected : undefined,
      retry: (latest) =>
        this.subscriptionEvent(latest, type, eventId, occurredAt, product, request),
    });
  }

  private async deliver(subscriptionId: string, type: string, planProduct?: string) {
    const current = await this.redis.hget(SUBSCRIPTIONS, subscriptionId);
    if (!current) throw new AppError('not_found');
    const event = await this.subscriptionEvent(
      current,
      type,
      `evt_fake_${randomUUID()}`,
      type === 'subscription.scheduled_cancel' ? null : new Date(),
      planProduct,
    );
    await this.listener?.(event);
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
    if (completed) {
      const checkout = JSON.parse(completed) as {
        order: { transaction?: string };
        request_id: string;
      };
      checkout.order.transaction ??= `tran_fake_${checkout.request_id}`;
      return checkout;
    }
    const pending = await this.redis.get(checkoutKey(checkoutId));
    return pending ? { id: checkoutId, status: 'pending' } : null;
  }

  async getSubscription(id: string) {
    const sub = await this.subscription(id);
    if (!sub) throw new AppError('not_found');
    // The old stand had exactly one transaction per subscription, keyed by the matching order.
    const last_transaction_id = sub.last_transaction_id ?? id.replace(/^sub_/, 'tran_');
    return {
      ...sub,
      last_transaction_id,
      mode: this.mode,
      updated_at: new Date(sub.updated_at).toISOString(),
    };
  }

  async cancelImmediately(id: string) {
    const sub = await this.redis.hget(SUBSCRIPTIONS, id);
    if (!sub) throw new AppError('not_found');
    await this.subscriptionEvent(sub, 'subscription.canceled', `evt_fake_${randomUUID()}`, null);
    return this.getSubscription(id);
  }

  async transactionPage(filter: ChargeFilter, page: number) {
    const items = (await this.transactions()).filter((row) => {
      if ('customer_id' in filter) return row.customer === filter.customer_id;
      if ('order_id' in filter) return row.order === filter.order_id;
      return (
        row.status === filter.status ||
        (filter.status === 'chargeback' && row.status === 'chargedBack')
      );
    });
    return {
      items,
      pagination: {
        current_page: page,
        total_pages: 1,
        prev_page: null,
        next_page: null,
        total_records: items.length,
      },
    };
  }

  async listSubscriptions(): Promise<Record<string, unknown>[]> {
    const all = await this.redis.hvals(SUBSCRIPTIONS);
    return all.map((value) => JSON.parse(value) as Record<string, unknown>);
  }

  async transactions(): Promise<Record<string, unknown>[]> {
    const all = await this.redis.hvals(TRANSACTIONS);
    const subscriptions = new Set(await this.redis.hkeys(SUBSCRIPTIONS));
    return all.map((value) => {
      const charge = JSON.parse(value) as FakeTransaction;
      // Older transactions had no subscription reference and used the same suffix as the order.
      const subscription = charge.order.replace(/^ord_/, 'sub_');
      if (!charge.subscription && subscriptions.has(subscription))
        charge.subscription = subscription;
      const customer = (charge.subscription ?? charge.order).replace(/^(sub|ord)_/, 'cus_');
      return { ...charge, customer, type: charge.subscription ? 'invoice' : 'payment' };
    });
  }
}
