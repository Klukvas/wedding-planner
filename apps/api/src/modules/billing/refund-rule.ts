import type { Payment } from '@wp/db';
import { z } from 'zod';

const money = z.object({
  status: z.enum(['paid', 'partialRefund', 'refunded']),
  amount_paid: z.int().positive(),
  refunded_amount: z.int().nonnegative().nullable(),
});

/** Only the provider's current transaction can establish how much went back. */
export function judgeCharge(row: Record<string, unknown>) {
  if (row.status === 'chargeback' || row.status === 'chargedBack')
    return { kind: 'disputed' } as const;
  const charge = money.safeParse(row).data;
  if (charge) {
    const { status, amount_paid: paid, refunded_amount: returned } = charge;
    if (returned && returned < paid) return { kind: 'partly', paid, returned } as const;
    if (status === 'refunded' && returned && returned >= paid)
      return { kind: 'refunded', paid, returned } as const;
    if (status === 'paid' && !returned) return { kind: 'paid' } as const;
  }
  return { kind: 'unknown' } as const;
}

/** `part` of `whole` as the same share of `ours`, rounded down, in whole numbers only. */
export const share = (part: number, whole: number, ours: number): number =>
  part >= whole ? ours : Number((BigInt(ours) * BigInt(part)) / BigInt(whole));

export type Reversal = Extract<
  ReturnType<typeof judgeCharge>,
  { kind: 'refunded' | 'partly' | 'disputed' }
>;

/** Null means no representable amount. Undefined means no increase, including stale replies. */
export function refundAmount(payment: Payment, result: Reversal) {
  if (result.kind === 'disputed') return;
  const ours = payment.paidAmountMinor;
  // A positive refund may also be too small to express in local minor units.
  const amount = ours && share(result.returned, result.paid, ours);
  if (!amount) return null;
  return amount > (payment.refundedAmountMinor ?? 0) ? amount : undefined;
}
