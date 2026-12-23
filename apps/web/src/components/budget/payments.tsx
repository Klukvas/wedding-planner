'use client';

import type { Locale } from '@wp/config/locales';
import type { PaymentDto, VendorDto } from '@wp/core/contracts/budget';
import { Pencil } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { longDate } from '@/lib/format';

export interface PaymentListProps {
  payments: PaymentDto[];
  /** Shows whose payment it is; left out inside a vendor's own card. */
  vendors: VendorDto[];
  showVendor?: boolean;
  money: (minor: number) => string;
  /** Today in the wedding's zone, YYYY-MM-DD. */
  today: string;
  canWrite: boolean;
  busyId: string | null;
  onEdit: (payment: PaymentDto) => void;
  onPaid: (payment: PaymentDto) => void;
}

export function PaymentList(props: PaymentListProps) {
  const t = useTranslations('budget');
  const locale = useLocale() as Locale;
  const names = new Map(props.vendors.map((v) => [v.id, v.name]));
  return (
    <ul className="divide-y divide-line">
      {props.payments.map((payment) => {
        const vendor = names.get(payment.vendorId) ?? '';
        const amount = props.money(payment.amountMinor);
        const overdue = payment.status === 'planned' && payment.dueDate < props.today;
        return (
          <li key={payment.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
            <div className="min-w-0 flex-1 basis-44">
              {props.showVendor ? <p className="font-medium break-words">{vendor}</p> : null}
              <p className="text-small text-text-secondary">
                {payment.status === 'paid' && payment.paidOn
                  ? t('payments.paidOn', { date: longDate(payment.paidOn, locale) })
                  : t('payments.dueOn', { date: longDate(payment.dueDate, locale) })}
              </p>
              {payment.note ? (
                <p className="text-caption break-words text-text-muted">{payment.note}</p>
              ) : null}
            </div>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <Badge tone={overdue ? 'danger' : payment.status === 'paid' ? 'ok' : 'neutral'}>
                {overdue ? t('payments.overdue') : t(`status.${payment.status}`)}
              </Badge>
              <span
                className={`font-medium tabular-nums ${payment.status === 'cancelled' ? 'text-text-muted line-through' : ''}`}
              >
                {amount}
              </span>
              {props.canWrite ? (
                <>
                  {payment.status === 'planned' ? (
                    <Button
                      size="sm"
                      loading={props.busyId === payment.id}
                      onClick={() => props.onPaid(payment)}
                      aria-label={t('payments.markPaidName', { vendor, amount })}
                    >
                      {t('payments.markPaid')}
                    </Button>
                  ) : null}
                  <IconButton
                    icon={Pencil}
                    label={t('payments.edit', { vendor, amount })}
                    onClick={() => props.onEdit(payment)}
                  />
                </>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Overdue and coming payments by date, then what is settled. */
export function sortPayments(payments: readonly PaymentDto[]): PaymentDto[] {
  const rank = { planned: 0, paid: 1, cancelled: 2 };
  return [...payments].sort(
    (a, b) => rank[a.status] - rank[b.status] || a.dueDate.localeCompare(b.dueDate),
  );
}
