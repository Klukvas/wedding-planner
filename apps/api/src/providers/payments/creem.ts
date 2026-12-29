import { modeOfBase, type PaymentMode } from './mode.js';
import { providerId } from './payments.js';
import { parseSignedEvent } from './signature.js';
import type {
  ChargeFilter,
  CheckoutRequest,
  CheckoutSession,
  PaymentProvider,
  ProviderEvent,
} from './payments.js';

export interface CreemOptions {
  apiKey: string;
  webhookSecret: string;
  apiBase: string;
}

interface Page {
  items?: Record<string, unknown>[];
  pagination?: { next_page?: number | null };
}

const PAGE_SIZE = 100;
/** A guard against a provider that never says "last page". */
const MAX_PAGES = 200;

/**
 * Client per the reference at docs.creem.io (docs/plan/evidence/creem-api.md). Test-mode captures
 * cover purchases, plan changes and refunds. Webhook shapes and renewals still follow the
 * documentation. The base URL keeps test and live configurations separate.
 */
export class CreemPayments implements PaymentProvider {
  readonly name = 'creem';
  readonly mode: PaymentMode;

  constructor(
    private readonly options: CreemOptions,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.mode = modeOfBase(options.apiBase);
  }

  private request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    return this.fetcher(`${this.options.apiBase.replace(/\/$/, '')}${path}`, {
      method,
      signal: AbortSignal.timeout(20_000),
      headers: { 'x-api-key': this.options.apiKey, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const response = await this.request(method, path, body);
    // The path may carry ids, never the body: provider errors can quote the buyer's address.
    if (!response.ok) throw new Error(`Payment provider answered ${response.status} on ${path}`);
    return (await response.json()) as T;
  }

  async createCheckout(request: CheckoutRequest): Promise<CheckoutSession> {
    // The price is defined by the product at the provider, one product per plan and currency.
    const json = await this.call<{ id?: string; checkout_url?: string }>('POST', '/checkouts', {
      product_id: request.productId,
      success_url: request.successUrl,
      request_id: request.requestId,
      customer: request.customerEmail ? { email: request.customerEmail } : undefined,
      metadata: request.metadata,
    });
    const checkoutId = providerId.safeParse(json.id).data;
    if (!checkoutId || !json.checkout_url) throw new Error('Payment provider returned no checkout');
    return { checkoutId, url: json.checkout_url };
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, unknown>): ProviderEvent {
    return parseSignedEvent(rawBody, headers, this.options.webhookSecret);
  }

  async cancelSubscription(subscriptionId: string): Promise<void> {
    await this.call('POST', `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
      mode: 'scheduled',
      onExecute: 'cancel',
    });
  }

  getSubscription(id: string): Promise<Record<string, unknown>> {
    return this.call('GET', `/subscriptions?subscription_id=${encodeURIComponent(id)}`);
  }

  cancelImmediately(id: string): Promise<Record<string, unknown>> {
    return this.call('POST', `/subscriptions/${encodeURIComponent(id)}/cancel`, {
      mode: 'immediate',
    });
  }

  transactionPage(filter: ChargeFilter, page: number): Promise<unknown> {
    const query = new URLSearchParams(filter);
    return this.call(
      'GET',
      `/transactions/search?${query}&page_number=${page}&page_size=${PAGE_SIZE}`,
    );
  }

  async changeSubscription(subscriptionId: string, productId: string): Promise<void> {
    await this.call('POST', `/subscriptions/${encodeURIComponent(subscriptionId)}/upgrade`, {
      product_id: productId,
      update_behavior: 'proration-charge-immediately',
    });
  }

  async customerPortalUrl(customerId: string): Promise<string> {
    const json = await this.call<{ customer_portal_link?: string }>('POST', '/customers/billing', {
      customer_id: customerId,
    });
    if (!json.customer_portal_link) throw new Error('Payment provider returned no portal link');
    return json.customer_portal_link;
  }

  async getCheckout(checkoutId: string): Promise<Record<string, unknown> | null> {
    const response = await this.request(
      'GET',
      `/checkouts?checkout_id=${encodeURIComponent(checkoutId)}`,
    );
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Payment provider answered ${response.status} on /checkouts`);
    }
    return (await response.json()) as Record<string, unknown>;
  }

  /**
   * A product as the provider sells it, or null when the id is unknown. Only the setup check
   * reads it. The error carries the status, so a refused key can be told apart from the rest.
   */
  async getProduct(productId: string): Promise<Record<string, unknown> | null> {
    const response = await this.request('GET', `/products/${encodeURIComponent(productId)}`);
    if (response.status === 404) return null;
    if (!response.ok) {
      const error = new Error(`Payment provider answered ${response.status} on /products`);
      throw Object.assign(error, { status: response.status });
    }
    return (await response.json()) as Record<string, unknown>;
  }

  private async pages(path: string, limit: number): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    let page: number | null = 1;
    for (let read = 0; page !== null && read < MAX_PAGES && items.length < limit; read += 1) {
      const json: Page = await this.call(
        'GET',
        `${path}?page_number=${page}&page_size=${PAGE_SIZE}`,
      );
      items.push(...(json.items ?? []));
      page = json.pagination?.next_page ?? null;
    }
    return items.slice(0, limit);
  }

  listSubscriptions(): Promise<Record<string, unknown>[]> {
    return this.pages('/subscriptions/search', PAGE_SIZE * MAX_PAGES);
  }
}
