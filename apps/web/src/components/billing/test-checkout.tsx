'use client';

import { useMutation } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import { FlaskConical } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { useProblemText } from '@/components/access/problem-text';
import { Button } from '@/components/ui/button';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { api } from '@/lib/api/client';
import { formatAmount } from '@/lib/format';

const LATE_MS = 15_000;
// The outcomes are sentences: they wrap instead of widening a phone's page.
const WRAPS = '!h-auto min-h-12 py-2 !whitespace-normal';

export interface FakeCheckout {
  requestId: string;
  planKey: string;
  amountMinor: number;
  currency: string;
  interval: 'once' | 'month' | 'year';
  successUrl: string;
}

type Outcome = 'paid' | 'late' | 'duplicate' | 'refund';

/** Stands in for the provider's page on a local installation: every ending a payment can have. */
export function TestCheckout({
  checkoutId,
  checkout,
}: {
  checkoutId: string;
  checkout: FakeCheckout;
}) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const problem = useProblemText();
  const [declined, setDeclined] = useState(false);
  const target = new URL(checkout.successUrl);
  const back = `${target.pathname}${target.search}`;

  const complete = () =>
    api<{ status: string }>(`/billing/fake/checkouts/${checkoutId}/complete`, { method: 'POST' });

  const run = useMutation({
    meta: { silent: true },
    mutationFn: async (outcome: Outcome) => {
      if (outcome === 'late') {
        // Outlives the navigation below, so the billing page is left waiting for it.
        setTimeout(() => void complete().catch(() => undefined), LATE_MS);
        return;
      }
      await complete();
      if (outcome === 'duplicate') await complete();
      if (outcome === 'refund') {
        await api('/billing/fake/events', {
          method: 'POST',
          body: { type: 'refund.created', requestId: checkout.requestId },
        });
      }
    },
    onSuccess: () => router.push(back),
  });

  const leave = () => {
    target.searchParams.delete('checkout');
    router.push(`${target.pathname}${target.search}`);
  };

  const choice = (outcome: Outcome) => (
    <Button
      size="lg"
      block
      className={WRAPS}
      variant={outcome === 'paid' ? 'primary' : 'secondary'}
      loading={run.variables === outcome && (run.isPending || run.isSuccess)}
      disabled={(run.isPending || run.isSuccess) && run.variables !== outcome}
      onClick={() => {
        setDeclined(false);
        run.mutate(outcome);
      }}
    >
      {t(`test.${outcome}`)}
    </Button>
  );

  return (
    <main className="mx-auto w-full max-w-md px-4 py-8 md:py-16">
      <p className="mb-6 flex items-center gap-2 rounded-m border-2 border-dashed border-warn bg-warn-soft px-3 py-3 font-medium text-warn">
        <FlaskConical size={20} aria-hidden="true" className="shrink-0" />
        {t('test.banner')}
      </p>
      <h1 className="font-display text-display-l">{t('test.title')}</h1>
      <p className="mt-2 text-text-secondary">{t('test.body')}</p>
      <dl className="my-6 border-t border-line-strong">
        <div className="flex justify-between gap-4 border-b border-line py-2.5">
          <dt>{t('test.item')}</dt>
          <dd>{t(`plans.${checkout.planKey}`)}</dd>
        </div>
        <div className="flex justify-between gap-4 border-b border-line py-2.5">
          <dt>{t('test.amount')}</dt>
          <dd className="text-right tabular-nums">
            {formatAmount(checkout.amountMinor, checkout.currency, locale)}
            <span className="block text-caption text-text-muted">
              {t(`test.${checkout.interval}`)}
            </span>
          </dd>
        </div>
      </dl>
      <h2 className="mb-3 text-small text-text-secondary">{t('test.outcomes')}</h2>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
        {choice('paid')}
        {choice('late')}
        {choice('duplicate')}
        {checkout.interval === 'once' ? choice('refund') : null}
        <Button
          size="lg"
          block
          className={WRAPS}
          disabled={run.isPending}
          onClick={() => setDeclined(true)}
        >
          {t('test.failed')}
        </Button>
        <Button
          size="lg"
          block
          className={WRAPS}
          variant="quiet"
          disabled={run.isPending}
          onClick={leave}
        >
          {t('test.back')}
        </Button>
      </div>
      {declined ? (
        <Notice tone="danger" role="alert" className="mt-4">
          {t('test.declined')}
        </Notice>
      ) : null}
      {run.error ? <InlineError className="mt-4">{problem(run.error)}</InlineError> : null}
    </main>
  );
}
