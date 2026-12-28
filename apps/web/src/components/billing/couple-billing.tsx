'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import type {
  CheckoutOpenDetails,
  PaymentDto,
  WeddingBillingDto,
} from '@wp/core/contracts/billing';
import { Check, Minus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { Button, TextLink } from '@/components/ui/button';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { SectionHeading } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { api } from '@/lib/api/client';
import { formatAmount } from '@/lib/format';
import { awaitingPayment } from './checkout';
import { CheckoutOpenDialog } from './checkout-open-dialog';
import { lockedSection, recallOrigin, rememberOrigin, type LockedSection } from './origin';
import { PaymentHistory, PaymentNotices } from './payments';
import { POLL_MS, ReturnStatus, usePatience } from './return-status';
import { useSalesNoticeFocus } from './sales-notice';
import { useBillingLayout } from './use-billing-layout';
import { useCheckout } from './use-checkout';

export interface PlanRow {
  key: string;
  free: boolean | number | null;
  full: boolean | number | null;
}

/** How long the provider keeps one payment page open for the same price. */
const OPEN_PAGE_MS = 30 * 60_000;

const noSubscription = () => () => {};

/**
 * The payment page that can still be continued: opened recently and in a currency still on sale.
 * A page in a currency no longer sold would only lead to a checkout the API refuses.
 */
export function resumablePayment(
  payments: readonly PaymentDto[],
  offers: readonly { currency: string }[],
  openedAt: number,
): PaymentDto | undefined {
  return payments.find(
    (p) =>
      p.status === 'pending' &&
      openedAt - Date.parse(p.createdAt) < OPEN_PAGE_MS &&
      offers.some((offer) => offer.currency === p.currency),
  );
}

/**
 * What the open payment page asks for: its own payment's amount, which stays known when its
 * currency is no longer sold, else today's price in that currency; null when neither is known.
 */
export function openPageAmount(
  open: Pick<CheckoutOpenDetails, 'requestId' | 'currency'>,
  payments: readonly PaymentDto[],
  offers: readonly { currency: string; amountMinor: number }[],
): { amountMinor: number; currency: string } | null {
  const own = payments.find((p) => p.requestId === open.requestId);
  if (own) return { amountMinor: own.amountMinor, currency: own.currency };
  const offer = offers.find((p) => p.currency === open.currency);
  return offer ? { amountMinor: offer.amountMinor, currency: offer.currency } : null;
}

export function CoupleBilling({
  weddingId,
  initial,
  rows,
  role,
  canPay,
  archived,
  timeZone,
  supportEmail,
  from,
  checkoutId,
}: {
  weddingId: string;
  initial: WeddingBillingDto;
  rows: readonly PlanRow[];
  role: 'couple' | 'studio' | 'helper';
  canPay: boolean;
  archived: boolean;
  timeZone: string;
  supportEmail: string;
  from: LockedSection | null;
  /** The purchase the provider sent the browser back from. */
  checkoutId: string | null;
}) {
  const t = useTranslations('billing');
  const nav = useTranslations('nav');
  const locale = useLocale() as Locale;
  const client = useQueryClient();
  const queryKey = ['billing', 'wedding', weddingId, initial.salesEnabled];
  const [openedAt] = useState(() => Date.now());

  const waitingFor = (data: WeddingBillingDto | undefined) => awaitingPayment(data, checkoutId);
  const [waiting, setWaiting] = useState(() => waitingFor(initial));
  const { patient, again } = usePatience(waiting);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<WeddingBillingDto>(`/weddings/${weddingId}/billing`, { signal }),
    initialData: initial,
    enabled: initial.salesEnabled,
    staleTime: 0,
    refetchInterval: ({ state }) => (patient && waitingFor(state.data) ? POLL_MS : false),
  });
  const billing = initial.salesEnabled ? query.data : initial;
  const nowWaiting = waitingFor(billing);
  if (nowWaiting !== waiting) setWaiting(nowWaiting);

  const full = billing.plan.key === 'couple_full';
  useBillingLayout(
    initial.plan.key,
    billing.plan.key,
    billing.salesEnabled !== initial.salesEnabled,
    query,
  );

  const stored = useSyncExternalStore(
    noSubscription,
    () => recallOrigin(weddingId),
    () => null,
  );
  const back = from ?? (checkoutId ? lockedSection(stored) : null);

  const [chosen, setChosen] = useState<string>(billing.currency);
  const offers = billing.prices.filter((p) => p.interval === 'once');
  const offer = offers.find((p) => p.currency === chosen) ?? offers[0];
  const priceText = offer ? formatAmount(offer.amountMinor, offer.currency, locale) : '';

  const refresh = useCallback(() => {
    void client.invalidateQueries({ queryKey: ['billing', 'wedding', weddingId] });
  }, [client, weddingId]);
  const checkout = useCheckout(
    `/weddings/${weddingId}/billing/checkout`,
    refresh,
    billing.salesEnabled,
  );
  const selling = billing.salesEnabled && !checkout.closed;
  const notice = useSalesNoticeFocus<HTMLDivElement>(
    checkout.closed || (!selling && checkout.busy),
  );
  const buy = (currency: string, replace?: boolean) => {
    rememberOrigin(weddingId, back);
    checkout.start({ currency, ...(replace ? { replace } : {}) });
  };

  const returned = selling ? billing.payments.find((p) => p.requestId === checkoutId) : undefined;
  // While the answer to a payment is on its way, offering to pay again would invite a second one.
  const confirming = returned?.status === 'pending' && patient;
  const unfinished = resumablePayment(billing.payments, offers, openedAt);
  const openPage = checkout.conflict?.open ?? null;
  const openAmount = openPage ? openPageAmount(openPage, billing.payments, offers) : null;

  const cell = (value: PlanRow['free']) =>
    value === null ? (
      t('gets.unlimited')
    ) : typeof value === 'number' ? (
      value
    ) : value ? (
      <>
        <Check size={16} aria-hidden="true" className="mx-auto text-accent" />
        <span className="sr-only">{t('gets.yes')}</span>
      </>
    ) : (
      <>
        <Minus size={16} aria-hidden="true" className="mx-auto text-text-muted" />
        <span className="sr-only">{t('gets.no')}</span>
      </>
    );

  return (
    <>
      {back ? (
        <p className="mb-3">
          <TextLink href={`/app/w/${weddingId}/${back}`}>
            {t('backTo', { section: nav(back) })}
          </TextLink>
        </p>
      ) : null}

      <ReturnStatus
        payment={returned}
        patient={patient}
        checking={query.isFetching}
        onCheck={() => {
          again();
          void query.refetch();
        }}
        paidText={t('return.paid')}
      />
      <PaymentNotices
        payments={billing.payments}
        held={billing.heldPayment}
        returnedId={returned?.requestId ?? null}
        covered={full}
        supportEmail={supportEmail}
        audience="couple"
      />

      <div className="mb-8 border-b border-line-strong pb-4">
        <p className="text-caption text-text-muted">{t('current')}</p>
        <p className="font-display text-display-s">{t(`plans.${billing.plan.key}`)}</p>
        <p className="mt-1 max-w-2xl text-text-secondary">
          {t(`source.${billing.plan.source}`, { days: LIMITS.studioGraceDaysAfterWedding })}
        </p>
      </div>

      <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-labelledby="gets-title" className={full ? undefined : 'order-2 lg:order-1'}>
          <SectionHeading id="gets-title" title={t('gets.title')} />
          <table className="w-full max-w-2xl border-collapse text-left">
            <thead>
              <tr className="border-b border-line-strong text-caption text-text-muted">
                <th scope="col" className="py-2 pr-3 font-normal">
                  {t('gets.feature')}
                </th>
                <th scope="col" className="w-24 px-2 py-2 text-center font-normal">
                  {t('gets.free')}
                </th>
                <th scope="col" className="w-24 py-2 text-center font-medium text-text">
                  {t('gets.full')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className="border-b border-line">
                  <th scope="row" className="py-2.5 pr-3 font-normal">
                    {t(`gets.${row.key}`)}
                  </th>
                  <td className="px-2 py-2.5 text-center text-small tabular-nums">
                    {cell(row.free)}
                  </td>
                  <td className="py-2.5 text-center text-small tabular-nums">{cell(row.full)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {full ? null : !selling ? (
          <Notice ref={notice} role="status" tabIndex={-1} className="order-1 lg:order-2">
            {t('sales.full')}
          </Notice>
        ) : (
          <section aria-labelledby="price-title" className="order-1 lg:order-2">
            <SectionHeading id="price-title" title={t('price.title')} />
            {!canPay ? (
              <Notice>
                {t(archived ? 'archived' : role === 'studio' ? 'onlyCouple' : 'helper')}
              </Notice>
            ) : !billing.purchasable || !offer ? (
              <Notice tone="warn">{t('price.unavailable')}</Notice>
            ) : (
              <div className="grid justify-items-start gap-4">
                {offers.length > 1 ? (
                  <Segmented
                    label={t('price.currency')}
                    value={offer.currency}
                    onValueChange={setChosen}
                    options={offers.map((p) => ({ value: p.currency, label: p.currency }))}
                  />
                ) : null}
                <div>
                  <p className="font-display text-display-l lining-nums tabular-nums">
                    {priceText}
                  </p>
                  <p className="text-text-secondary">{t('price.once')}</p>
                </div>
                {unfinished && !confirming && !billing.heldPayment ? (
                  <Notice
                    action={
                      <Button
                        size="sm"
                        loading={checkout.busy}
                        onClick={() => buy(unfinished.currency)}
                      >
                        {t('price.continue')}
                      </Button>
                    }
                  >
                    {t('price.open', {
                      price: formatAmount(unfinished.amountMinor, unfinished.currency, locale),
                    })}
                  </Notice>
                ) : null}
                {/* Money already taken is not asked for twice. */}
                {billing.heldPayment ||
                confirming ||
                unfinished?.currency === offer.currency ? null : (
                  <Button
                    variant="primary"
                    size="lg"
                    loading={checkout.busy}
                    onClick={() => buy(offer.currency)}
                  >
                    {t('price.pay', { price: priceText })}
                  </Button>
                )}
                {checkout.error ? <InlineError>{checkout.error}</InlineError> : null}
                <p className="text-small text-text-muted">{t('price.note')}</p>
              </div>
            )}
          </section>
        )}
      </div>

      {role === 'couple' ? (
        <PaymentHistory payments={billing.payments} timeZone={timeZone} />
      ) : null}

      {selling && openPage ? (
        <CheckoutOpenDialog
          open={openPage}
          openPlan={t(`plans.${openPage.planKey}`)}
          openPrice={
            openAmount
              ? formatAmount(openAmount.amountMinor, openAmount.currency, locale)
              : openPage.currency
          }
          nextPrice={priceText}
          onReplace={() => buy(checkout.conflict!.wanted.currency, true)}
          onClose={checkout.dismiss}
        />
      ) : null}
    </>
  );
}
