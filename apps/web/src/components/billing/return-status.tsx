'use client';

import type { PaymentDto } from '@wp/core/contracts/billing';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/inline-error';

const PATIENCE_MS = 60_000;
export const POLL_MS = 2_000;

/** Asked until the answer is final; the address bar proves nothing about a payment. */
export function usePatience(waiting: boolean) {
  const [round, setRound] = useState(0);
  const [spentRound, setSpentRound] = useState(-1);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSpentRound(round), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [waiting, round]);
  return { patient: spentRound !== round, again: () => setRound((value) => value + 1) };
}

export function ReturnStatus({
  payment,
  patient,
  checking,
  onCheck,
  paidText,
  supportEmail,
}: {
  /** The purchase named in the address, as the server knows it. */
  payment: PaymentDto | undefined;
  patient: boolean;
  checking: boolean;
  onCheck: () => void;
  paidText: string;
  supportEmail: string;
}) {
  const t = useTranslations('billing.return');
  if (!payment) return null;
  const { status, refundDue } = payment;
  if (status === 'pending') {
    return (
      <Notice
        role="status"
        className="mb-6"
        action={
          patient ? null : (
            <Button size="sm" loading={checking} onClick={onCheck}>
              {t('check')}
            </Button>
          )
        }
      >
        {t(patient ? 'waiting' : 'slow')}
      </Notice>
    );
  }
  const [tone, text] =
    refundDue === 'duplicate'
      ? (['warn', t('duplicate')] as const)
      : status === 'held' || refundDue
        ? (['warn', t('held', { email: supportEmail })] as const)
        : status === 'paid'
          ? (['ok', paidText] as const)
          : (['warn', t(status)] as const);
  return (
    <Notice tone={tone} role="status" className="mb-6">
      {text}
    </Notice>
  );
}
