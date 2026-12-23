import type { BillingInterval, PlanKey, PriceCurrency } from '@wp/config/plans';

export interface CheckoutRequest {
  /** Our Payment.requestId, echoed back by the provider. */
  requestId: string;
  planKey: PlanKey;
  productId: string;
  amountMinor: number;
  currency: PriceCurrency;
  interval: BillingInterval;
  successUrl: string;
  customerEmail?: string;
  metadata: Record<string, string>;
}

export interface CheckoutSession {
  checkoutId: string;
  url: string;
}

export interface ProviderEvent {
  id: string;
  type: string;
  occurredAt: Date;
  object: Record<string, unknown>;
}

export interface PaymentProvider {
  readonly name: 'fake' | 'creem';
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession>;
  /** Verifies the signature over the raw bytes; throws AppError token_invalid otherwise. */
  parseWebhook(rawBody: Buffer, headers: Record<string, unknown>): ProviderEvent;
  cancelSubscription(subscriptionId: string): Promise<void>;
  customerPortalUrl(customerId: string): Promise<string>;
  /** For the daily reconciliation. */
  listSubscriptions(status?: string): Promise<Record<string, unknown>[]>;
  listTransactions(limit: number): Promise<Record<string, unknown>[]>;
}

export const PAYMENTS = Symbol('PAYMENTS');
