import type { PaymentDto } from '@wp/core/contracts/billing';
import { ApiError } from '../../lib/api/error';

export const salesDisabled = (error: unknown) =>
  error instanceof ApiError &&
  error.code === 'feature_unavailable' &&
  (error.details as { reason?: string } | undefined)?.reason === 'sales_disabled';

export function awaitingPayment(
  data: { salesEnabled: boolean; payments: PaymentDto[] } | undefined,
  checkoutId: string | null,
) {
  return Boolean(
    data?.salesEnabled &&
    checkoutId !== null &&
    data.payments.some((p) => p.requestId === checkoutId && p.status === 'pending'),
  );
}
