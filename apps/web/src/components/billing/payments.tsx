'use client';

import type { Locale } from '@wp/config/locales';
import type { PaymentDto, PaymentStatusDto } from '@wp/core/contracts/billing';
import { todayIn } from '@wp/core/time';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Notice } from '@/components/ui/inline-error';
import { SectionHeading } from '@/components/ui/page-header';
import { longDate } from '@/lib/format';
import { formatPrice } from './money';

const TONES: Record<PaymentStatusDto, BadgeTone> = {
  pending: 'neutral',
  paid: 'ok',
  failed: 'neutral',
  refunded: 'neutral',
  disputed: 'warn',
  held: 'warn',
};

/**
 * Money that did not do what it was paid for, said above everything else. A refund or a dispute
 * only matters while nothing else gives the plan.
 */
export function PaymentNotices({
  payments,
  covered,
  supportEmail,
}: {
  payments: readonly PaymentDto[];
  covered: boolean;
  supportEmail: string;
}) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  const price = (p: PaymentDto) => formatPrice(locale, p.amountMinor, p.currency);
  const lost = covered
    ? undefined
    : payments.find((p) => p.status === 'refunded' || p.status === 'disputed');
  return (
    <>
      {payments.map((payment) =>
        payment.refundDue ? (
          <Notice key={payment.requestId} tone="warn" role="status" className="mb-3">
            {t('notice.refundDue', {
              price: price(payment),
              reason: t(`reasons.${payment.refundDue}`),
            })}
          </Notice>
        ) : payment.status === 'held' ? (
          <Notice key={payment.requestId} tone="warn" role="status" className="mb-3">
            {t('notice.held', { price: price(payment), email: supportEmail })}
          </Notice>
        ) : null,
      )}
      {lost ? (
        <Notice tone="warn" role="status" className="mb-3">
          {t(lost.status === 'refunded' ? 'notice.refunded' : 'notice.disputed', {
            price: price(lost),
          })}
        </Notice>
      ) : null}
    </>
  );
}

export function PaymentHistory({
  payments,
  timeZone,
}: {
  payments: readonly PaymentDto[];
  timeZone: string;
}) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  return (
    <section aria-labelledby="payments-title" className="mt-10">
      <SectionHeading id="payments-title" title={t('history.title')} />
      {payments.length === 0 ? (
        <p className="text-text-muted">{t('history.empty')}</p>
      ) : (
        <ul className="border-t border-line-strong">
          {payments.map((payment) => (
            // Two lines on a phone: what and how much, then when and how it ended.
            <li
              key={payment.requestId}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 border-b border-line py-3 md:grid-cols-[11rem_minmax(0,1fr)_auto_7rem]"
            >
              <span className="min-w-0 max-md:order-1">{t(`plans.${payment.planKey}`)}</span>
              <span className="text-right tabular-nums max-md:order-2 md:order-1">
                {formatPrice(locale, payment.amountMinor, payment.currency)}
                {payment.paid &&
                (payment.paid.currency !== payment.currency ||
                  payment.paid.amountMinor !== payment.amountMinor) ? (
                  <span className="block text-caption text-text-muted">
                    {t('history.charged', {
                      amount: formatPrice(locale, payment.paid.amountMinor, payment.paid.currency),
                    })}
                  </span>
                ) : null}
              </span>
              <span className="text-small text-text-muted tabular-nums max-md:order-3 md:-order-1">
                {longDate(todayIn(timeZone, new Date(payment.paidAt ?? payment.createdAt)), locale)}
              </span>
              <span className="justify-self-end max-md:order-4 md:order-2">
                <Badge tone={TONES[payment.status]}>{t(`history.status.${payment.status}`)}</Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
