/**
 * The parts of the provider's objects that we act on. Everything is optional and unknown fields
 * are ignored: the provider may add or nest things, and a strict schema would drop payments.
 */
import { PLAN_KEYS } from '@wp/config/plans';
import { z } from 'zod';

const text = z.string().min(1).max(200);

/** A related object arrives either expanded or as its id. */
const reference = z
  .union([text, z.looseObject({ id: text })])
  .transform((value) => (typeof value === 'string' ? value : value.id))
  .optional()
  .catch(undefined);

const amount = z.number().int().nonnegative().optional().catch(undefined);
const instant = z
  .string()
  .transform((value) => new Date(value))
  .refine((value) => !Number.isNaN(value.getTime()))
  .nullable()
  .optional()
  .catch(undefined);
/** What the checkout asked for, as we wrote it into the metadata. */
const ordered = z.object({
  planKey: z.enum(PLAN_KEYS),
  interval: z.enum(['once', 'month', 'year']),
  currency: z.enum(['UAH', 'PLN', 'EUR', 'USD']),
  amountMinor: z.coerce.number().int().positive(),
});

const metadata = z
  .record(z.string(), z.unknown())
  .optional()
  .catch(undefined)
  .transform((value) => ({
    requestId: typeof value?.requestId === 'string' ? value.requestId : undefined,
    studioId: typeof value?.studioId === 'string' ? value.studioId : undefined,
    weddingId: typeof value?.weddingId === 'string' ? value.weddingId : undefined,
    userId: typeof value?.userId === 'string' ? value.userId : undefined,
    order: ordered.safeParse(value).data,
  }));

export const subscriptionObject = z.looseObject({
  id: text,
  product: reference,
  customer: reference,
  status: text.optional().catch(undefined),
  current_period_start_date: instant,
  current_period_end_date: instant,
  canceled_at: instant,
  metadata,
});
export type SubscriptionObject = z.output<typeof subscriptionObject>;

/** The order with the money on it; an unexpanded one arrives as its id alone. */
const order = z
  .union([
    text.transform((id) => ({
      id,
      amount: undefined,
      currency: undefined,
      amount_due: undefined,
      amount_paid: undefined,
      discount_amount: undefined,
      tax_amount: undefined,
    })),
    z.looseObject({
      id: text.optional().catch(undefined),
      amount,
      currency: text.optional().catch(undefined),
      amount_due: amount,
      amount_paid: amount,
      discount_amount: amount,
      tax_amount: amount,
    }),
  ])
  .optional()
  .catch(undefined);
export type OrderObject = NonNullable<z.output<typeof order>>;

export const checkoutObject = z.looseObject({
  id: text,
  request_id: text.optional().catch(undefined),
  status: text.optional().catch(undefined),
  product: reference,
  order,
  subscription: subscriptionObject.optional().catch(undefined),
  metadata,
});
export type CheckoutObject = z.output<typeof checkoutObject>;

const transaction = z.looseObject({
  id: text.optional().catch(undefined),
  order: reference,
  status: text.optional().catch(undefined),
  amount,
  amount_paid: amount,
  refunded_amount: amount,
});
export type TransactionObject = z.output<typeof transaction>;
export const transactionObject = transaction;

/** Refunds and disputes point back at the money in several ways; any of them will do. */
export const reversalObject = z.looseObject({
  refund_amount: amount,
  transaction: transaction.optional().catch(undefined),
  order: reference,
  checkout: z
    .looseObject({ id: text, request_id: text.optional().catch(undefined), metadata })
    .optional()
    .catch(undefined),
  metadata,
});
export type ReversalObject = z.output<typeof reversalObject>;
