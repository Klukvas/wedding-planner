/**
 * The parts of the provider's objects that we act on. Everything is optional and unknown fields
 * are ignored: the provider may add or nest things, and a strict schema would drop payments.
 */
import { PLAN_KEYS } from '@wp/config/plans';
import { z } from 'zod';
import { providerId as id } from '../../providers/payments/payments.js';

const text = z.string().min(1).max(200);
const optionalId = id.optional().catch(undefined);

/** A related object arrives either expanded or as its id. */
export const providerReference = z.union([id, z.object({ id }).transform((v) => v.id)]);
const reference = providerReference.optional().catch(undefined);

const label = text.optional().catch(undefined);
/** Whether the provider handled this in test or live mode; only the value it reports. */
const mode = label;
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
    requestId: optionalId.parse(value?.requestId),
    studioId: optionalId.parse(value?.studioId),
    weddingId: optionalId.parse(value?.weddingId),
    userId: optionalId.parse(value?.userId),
    order: ordered.safeParse(value).data,
  }));

export const subscriptionObject = z.looseObject({
  id,
  product: reference,
  customer: reference,
  status: text.optional().catch(undefined),
  current_period_start_date: instant,
  current_period_end_date: instant,
  canceled_at: instant,
  metadata,
  mode,
});
export type SubscriptionObject = z.output<typeof subscriptionObject>;

/** The order with the money on it; an unexpanded one arrives as its id alone. */
const order = z
  .union([
    id.transform((id) => ({
      id,
      transaction: undefined,
      amount: undefined,
      currency: undefined,
      amount_due: undefined,
      amount_paid: undefined,
      discount_amount: undefined,
      tax_amount: undefined,
    })),
    z.looseObject({
      id: optionalId,
      transaction: reference,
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

/**
 * A related object that is acted on only when it comes expanded. Its id alone is kept apart
 * (`subscriptionId`, `checkoutId`), so an unexpanded one is never taken for a whole one.
 */
const related = <T extends z.ZodType<{ id: string }>>(object: T) =>
  z.union([id, object]).optional().catch(undefined);
const split = <T extends { id: string }>(value: string | T | undefined) =>
  typeof value === 'string' ? { object: undefined, id: value } : { object: value, id: value?.id };

export const checkoutObject = z
  .looseObject({
    id,
    request_id: optionalId,
    status: text.optional().catch(undefined),
    product: reference,
    order,
    subscription: related(subscriptionObject),
    metadata,
    mode,
  })
  .transform(({ subscription, ...checkout }) => {
    const { object, id } = split(subscription);
    return { ...checkout, subscription: object, subscriptionId: id };
  });
export type CheckoutObject = z.output<typeof checkoutObject>;

const transaction = z.looseObject({
  id: optionalId,
  order: reference,
  subscription: reference,
  status: text.optional().catch(undefined),
  amount,
  amount_paid: amount,
  refunded_amount: amount,
  currency: label,
  mode,
});
export const transactionObject = transaction;
const reversedTransaction = z
  .union([id.transform((id) => transaction.parse({ id })), transaction])
  .optional()
  .catch(undefined);

/**
 * Refunds and disputes point back at the money in several ways; any of them will do. `id` is
 * the refund's or dispute's own; `refund_amount` is in `refund_currency`, the buyer's currency.
 */
export const reversalObject = z
  .looseObject({
    id: optionalId,
    refund_amount: amount,
    refund_currency: label,
    transaction: reversedTransaction,
    order: reference,
    checkout: related(z.looseObject({ id, request_id: optionalId, metadata })),
    subscription: reference,
    metadata,
    mode,
  })
  .transform(({ checkout, ...reversal }) => {
    const { object, id } = split(checkout);
    return { ...reversal, checkout: object, checkoutId: id };
  });
export type ReversalObject = z.output<typeof reversalObject>;

/** A product as the provider sells it; `price` is in minor units of `currency`. */
export const productObject = z.looseObject({
  id,
  price: amount,
  currency: label,
  billing_type: label,
  billing_period: label,
  status: label,
  mode,
});
export type ProductObject = z.output<typeof productObject>;
