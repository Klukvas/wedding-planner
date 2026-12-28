/** Request and response contracts of the billing area. */
import { z } from 'zod';
import type { PlanSource } from '../entitlements.js';
import type { SubscriptionStatus } from '../entitlements.js';
import { currencySchema, idSchema, localeSchema } from './common.js';

export const STUDIO_PLAN_KEYS = ['studio_start', 'studio_pro', 'studio_brand'] as const;
export type StudioPlanKey = (typeof STUDIO_PLAN_KEYS)[number];

export const pricingQuerySchema = z.object({
  currency: currencySchema.optional(),
  /** Currency of the wedding being planned, used when no currency is chosen. */
  weddingCurrency: currencySchema.optional(),
  /** Still accepted from older clients; prices no longer depend on the language. */
  locale: localeSchema.optional(),
});

/**
 * One payment page is open per wedding and per studio. While it is, another plan or currency is
 * refused with `checkout_open`; `replace` gives the open page up and opens a new one, also for
 * the same choice. A page whose price has changed since is replaced without asking.
 */
const replace = z.boolean().optional();

export const coupleCheckoutSchema = z.strictObject({
  currency: currencySchema.optional(),
  replace,
});

export const studioCheckoutSchema = z.strictObject({
  replace,
  planKey: z.enum(STUDIO_PLAN_KEYS),
  interval: z.enum(['month', 'year']).default('month'),
  currency: currencySchema.optional(),
});

export const changePlanSchema = z.strictObject({
  planKey: z.enum(STUDIO_PLAN_KEYS),
  interval: z.enum(['month', 'year']).default('month'),
});

export const FAKE_EVENT_TYPES = [
  'checkout.completed',
  'refund.created',
  'dispute.created',
  'subscription.active',
  'subscription.paid',
  'subscription.canceled',
  'subscription.scheduled_cancel',
  'subscription.past_due',
  'subscription.unpaid',
  'subscription.expired',
  'subscription.trialing',
  'subscription.paused',
  'subscription.update',
] as const;
export type FakeEventType = (typeof FAKE_EVENT_TYPES)[number];

/** Development only: makes the fake provider emit one signed event. */
export const fakeEventSchema = z.strictObject({
  type: z.enum(FAKE_EVENT_TYPES),
  /** The purchase the event is about. */
  requestId: idSchema,
  /** Repeating an id imitates a redelivery. */
  eventId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/)
    .optional(),
  /** When the provider says it happened; a past value imitates a late delivery. */
  occurredAt: z.iso.datetime().optional(),
  /** false changes the provider's state but loses the webhook, for reconciliation. */
  deliver: z.boolean().default(true),
  /** New plan of a `subscription.update`. */
  planKey: z.enum(STUDIO_PLAN_KEYS).optional(),
  /** Refunded amount; the whole payment when omitted. */
  refundAmountMinor: z.number().int().positive().optional(),
});
export type FakeEventInput = z.infer<typeof fakeEventSchema>;

export const requestIdParamsSchema = z.object({ requestId: idSchema });

export type Currency = z.infer<typeof currencySchema>;
export type PriceIntervalDto = 'once' | 'month' | 'year';
/** `held`: the money arrived but grants nothing until the operator has looked at it. */
export type PaymentStatusDto = 'pending' | 'paid' | 'failed' | 'refunded' | 'disputed' | 'held';

/** Why a payment waits for the operator, usually for a refund. */
export type RefundReason =
  /** The wedding or studio already had what was bought. */
  | 'duplicate'
  | 'underpaid'
  | 'currency'
  /** The provider did not say what was charged. */
  | 'unverified'
  | 'product'
  /** The wedding or studio no longer exists. */
  | 'orphaned';

/** `details` of the 409 that answers a checkout while another price's page is open. */
export interface CheckoutOpenDetails {
  reason: 'checkout_open';
  requestId: string;
  planKey: string;
  interval: PriceIntervalDto;
  currency: Currency;
  /** The open page, to continue there; null while it is still being created. */
  url: string | null;
  /** When it stops counting and any price can be chosen again. */
  expiresAt: string;
}

export interface PriceDto {
  currency: Currency;
  interval: PriceIntervalDto;
  amountMinor: number;
}

export interface PlanOfferDto {
  key: 'couple_free' | 'couple_full' | StudioPlanKey;
  audience: 'couple' | 'studio';
  limits: {
    maxTables: number | null;
    aiGenerations: number | null;
    maxActiveWeddings: number | null;
    teamSize: number | null;
  };
  features: Record<string, boolean>;
  /** Only what can be bought now: yearly prices appear with annual billing on. */
  prices: PriceDto[];
}

export interface PricingDto {
  salesEnabled: boolean;
  /** The currency to show first. */
  currency: Currency;
  currencies: Currency[];
  annualBilling: boolean;
  plans: PlanOfferDto[];
}

export interface CheckoutDto {
  requestId: string;
  /** The provider's payment page. */
  url: string;
}

export interface PaymentDto {
  requestId: string;
  status: PaymentStatusDto;
  planKey: string;
  interval: PriceIntervalDto;
  currency: Currency;
  amountMinor: number;
  createdAt: string;
  paidAt: string | null;
  refundedAt: string | null;
  /** Returned so far, a part or all of it; null while nothing has gone back. */
  refunded: { amountMinor: number; currency: string } | null;
  /** What the provider charged, taxes included; null until it says so. */
  paid: { amountMinor: number; currency: string } | null;
  refundDue: RefundReason | null;
}

export interface WeddingBillingDto {
  salesEnabled: boolean;
  plan: { key: 'couple_free' | 'couple_full'; source: PlanSource };
  /** Currency to offer first, and the price of the Full plan in every sold currency. */
  currency: Currency;
  prices: PriceDto[];
  purchasable: boolean;
  unavailableReason: 'already_purchased' | 'covered_by_studio' | 'sales_disabled' | null;
  payments: PaymentDto[];
  /**
   * Money already taken that grants nothing yet: say so before offering to pay again. Null for
   * whoever does not see payments.
   */
  heldPayment: PaymentDto | null;
}

export interface SubscriptionDto {
  planKey: StudioPlanKey;
  interval: PriceIntervalDto;
  currency: Currency;
  status: SubscriptionStatus;
  /** Whether it grants the plan right now, grace periods included. */
  active: boolean;
  currentPeriodEnd: string | null;
  canceledAt: string | null;
}

export interface StudioBillingDto {
  salesEnabled: boolean;
  /** The one that counts now. */
  subscription: SubscriptionDto | null;
  /** Every subscription still charged or still running; `cancel` ends all of them. */
  subscriptions: SubscriptionDto[];
  plans: PlanOfferDto[];
  currency: Currency;
  annualBilling: boolean;
  usage: { activeWeddings: number; members: number };
  portalAvailable: boolean;
  payments: PaymentDto[];
  /** As in the wedding's billing; only the owner gets it. */
  heldPayment: PaymentDto | null;
}
