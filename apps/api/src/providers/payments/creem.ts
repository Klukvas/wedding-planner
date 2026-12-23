import { parseSignedEvent } from './signature.js';
import type {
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

/**
 * Client per docs/plan/evidence/creem-api.md. The exact schema of request_id and the field
 * names of the list and portal answers must be confirmed against a test account.
 */
export class CreemPayments implements PaymentProvider {
  readonly name = 'creem';

  constructor(
    private readonly options: CreemOptions,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const response = await this.fetcher(`${this.options.apiBase.replace(/\/$/, '')}${path}`, {
      method,
      signal: AbortSignal.timeout(20_000),
      headers: { 'x-api-key': this.options.apiKey, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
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
    if (!json.id || !json.checkout_url) throw new Error('Payment provider returned no checkout');
    return { checkoutId: json.id, url: json.checkout_url };
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, unknown>): ProviderEvent {
    return parseSignedEvent(rawBody, headers, this.options.webhookSecret);
  }

  async cancelSubscription(subscriptionId: string): Promise<void> {
    await this.call('POST', `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {});
  }

  async customerPortalUrl(customerId: string): Promise<string> {
    const json = await this.call<{ customer_portal_link?: string }>('POST', '/customers/billing', {
      customer_id: customerId,
    });
    if (!json.customer_portal_link) throw new Error('Payment provider returned no portal link');
    return json.customer_portal_link;
  }

  async listSubscriptions(status?: string): Promise<Record<string, unknown>[]> {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    const json = await this.call<{ items?: Record<string, unknown>[] }>(
      'GET',
      `/subscriptions/search${query}`,
    );
    return json.items ?? [];
  }

  async listTransactions(limit: number): Promise<Record<string, unknown>[]> {
    const json = await this.call<{ items?: Record<string, unknown>[] }>(
      'GET',
      `/transactions/search?limit=${limit}`,
    );
    return json.items ?? [];
  }
}
