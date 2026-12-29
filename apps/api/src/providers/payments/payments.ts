import type { BillingInterval, PlanKey, PriceCurrency } from '@wp/config/plans';
import { AppError } from '@wp/core/errors';
import { z } from 'zod';
import type { PaymentMode } from './mode.js';

// A blank reference must never become a permanent purchase id or link unrelated charges.
export const providerId = z.string().max(200).regex(/\S/);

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

export type ReversalStatus = 'refunded' | 'partialRefund' | 'chargeback';
export type ChargeFilter =
  { customer_id: string } | { order_id: string } | { status: ReversalStatus };

export interface PaymentProvider {
  readonly name: 'fake' | 'creem' | 'off';
  /** Which events it may accept; null when sales are off. */
  readonly mode: PaymentMode | null;
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession>;
  /** Verifies the signature over the raw bytes; throws AppError unauthenticated otherwise. */
  parseWebhook(rawBody: Buffer, headers: Record<string, unknown>): ProviderEvent;
  /** Ends the subscription with the paid period; the outcome arrives as a webhook. */
  cancelSubscription(subscriptionId: string): Promise<void>;
  /** Moves the subscription to another product; the outcome arrives as a webhook. */
  changeSubscription(subscriptionId: string, productId: string): Promise<void>;
  customerPortalUrl(customerId: string): Promise<string>;
  getSubscription(subscriptionId: string): Promise<Record<string, unknown>>;
  cancelImmediately(subscriptionId: string): Promise<Record<string, unknown>>;
  transactionPage(filter: ChargeFilter, page: number): Promise<unknown>;
  getCheckout(checkoutId: string): Promise<Record<string, unknown> | null>;
  listSubscriptions(): Promise<Record<string, unknown>[]>;
}

export const salesDisabled = () =>
  new AppError('feature_unavailable', 'Sales are disabled', { reason: 'sales_disabled' });

export function requireSales(driver: PaymentProvider['name']): void {
  if (driver === 'off') throw salesDisabled();
}

export const PAYMENTS = Symbol('PAYMENTS');
