'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import type { PlanOfferDto, StudioBillingDto, SubscriptionDto } from '@wp/core/contracts/billing';
import { ExternalLink } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useProblemText } from '@/components/access/problem-text';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button, TextLink } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { SectionHeading } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { formatAmount, longDate } from '@/lib/format';
import { useErrorText } from '@/lib/query/use-error-text';
import { awaitingPayment, salesDisabled } from './checkout';
import { CheckoutOpenDialog } from './checkout-open-dialog';
import { recallOrigin, rememberOrigin, studioSection, type StudioSection } from './origin';
import { PaymentHistory, PaymentNotices } from './payments';
import { POLL_MS, ReturnStatus, usePatience } from './return-status';
import { useSalesNoticeFocus } from './sales-notice';
import { billed, consequences, inEffect, signature, type Consequence } from './studio-rules';
import { useBillingLayout } from './use-billing-layout';
import { useCheckout } from './use-checkout';

type Interval = 'month' | 'year';

const noSubscription = () => () => {};

const TONES: Partial<Record<SubscriptionDto['status'], BadgeTone>> = {
  active: 'ok',
  trialing: 'ok',
  past_due: 'warn',
  unpaid: 'danger',
  incomplete: 'warn',
};

export function StudioBilling({
  studioId,
  initial,
  owner,
  brandingOn,
  checkoutId,
  supportEmail,
  timeZone,
  from,
}: {
  studioId: string;
  initial: StudioBillingDto;
  owner: boolean;
  brandingOn: boolean;
  /** The purchase the provider sent the browser back from. */
  checkoutId: string | null;
  supportEmail: string;
  timeZone: string;
  /** The studio screen whose limit led here. */
  from: StudioSection | null;
}) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  const nav = useTranslations('nav');
  const stored = useSyncExternalStore(
    noSubscription,
    () => recallOrigin(studioId),
    () => null,
  );
  const back = from ?? (checkoutId ? studioSection(stored) : null);
  const toast = useToast();
  const problem = useProblemText();
  const errorText = useErrorText();

  const [asked, setAsked] = useState<{ kind: 'changed' | 'cancelled'; before: string } | null>(
    null,
  );
  const returnPending = (data: StudioBillingDto | undefined) => awaitingPayment(data, checkoutId);
  const [waiting, setWaiting] = useState(() => returnPending(initial));
  const { patient, again } = usePatience(waiting || asked !== null);

  const query = useQuery({
    queryKey: ['billing', 'studio', studioId, initial.salesEnabled],
    enabled: initial.salesEnabled,
    queryFn: ({ signal }) => api<StudioBillingDto>(`/studios/${studioId}/billing`, { signal }),
    initialData: initial,
    staleTime: 0,
    refetchInterval: ({ state }) =>
      state.data?.salesEnabled && patient && (asked !== null || returnPending(state.data))
        ? POLL_MS
        : false,
  });
  const data = initial.salesEnabled ? query.data : initial;
  const nowWaiting = returnPending(data);
  if (nowWaiting !== waiting) setWaiting(nowWaiting);

  const current = signature(data);
  const [answered, setAnswered] = useState<'changed' | 'cancelled' | null>(null);
  if (asked && asked.before !== current) {
    setAsked(null);
    setAnswered(asked.kind);
  }

  useBillingLayout(signature(initial), current, data.salesEnabled !== initial.salesEnabled, query);

  const refetch = query.refetch;
  const refresh = useCallback(() => void refetch(), [refetch]);
  const checkout = useCheckout(`/studios/${studioId}/billing/checkout`, refresh, data.salesEnabled);

  const sub = inEffect(data);
  const charged = data.subscriptions.filter((s) => billed(s, data.heldPayment !== null));
  const single = charged.length === 1 ? charged[0]! : null;
  const settled = single?.status === 'active' || single?.status === 'trialing';
  // Nothing can be bought or changed until the held money is settled by hand.
  const heldUp = data.heldPayment !== null && !settled;
  // Bought while a cancelled, higher plan still runs: charged now, in force afterwards.
  const next = settled && sub?.status === 'scheduled_cancel' && single !== sub ? single : null;
  const cancellable = data.subscriptions.filter((s) => s.status !== 'scheduled_cancel');
  const currentOffer = data.plans.find((p) => p.key === sub?.planKey);
  // Limits of a plan that has ended bind nothing.
  const inForce = sub?.active ? currentOffer : undefined;
  const ended = sub?.status === 'canceled' || sub?.status === 'expired';

  const [interval, setEvery] = useState<Interval>(sub?.interval === 'year' ? 'year' : 'month');
  const priceOf = (offer: PlanOfferDto | undefined, every: string, currency: string) =>
    offer?.prices.find((p) => p.interval === every && p.currency === currency);
  const label = (amountMinor: number, currency: string, every: string) =>
    t(every === 'year' ? 'studio.perYear' : 'studio.perMonth', {
      price: formatAmount(amountMinor, currency, locale),
    });
  const currency = single?.currency ?? data.currency;

  const [target, setTarget] = useState<PlanOfferDto | null>(null);
  const change = useMutation({
    meta: { silent: true },
    // The dialog closes with the sales; the page and its layout have to learn why.
    onError: (error) => salesDisabled(error) && refresh(),
    mutationFn: (planKey: string) =>
      api(`/studios/${studioId}/billing/change-plan`, {
        method: 'POST',
        body: { planKey, interval },
      }),
    onSuccess: () => {
      setTarget(null);
      setAsked({ kind: 'changed', before: current });
      again();
      void query.refetch();
    },
  });
  const report = (error: unknown) => {
    if (salesDisabled(error)) return refresh();
    const message = errorText(error);
    toast({ id: message, tone: 'error', message });
  };
  const cancel = useMutation({
    meta: { silent: true },
    onError: report,
    mutationFn: () => api(`/studios/${studioId}/billing/cancel`, { method: 'POST' }),
    onSuccess: () => {
      setAsked({ kind: 'cancelled', before: current });
      again();
      void query.refetch();
    },
  });
  const portal = useMutation({
    meta: { silent: true },
    onError: report,
    mutationFn: () =>
      api<{ url: string }>(`/studios/${studioId}/billing/portal`, { method: 'POST' }),
    onSuccess: ({ url }) => window.location.assign(url),
  });
  // Back from the provider the page may come from the browser's cache, spinner and all.
  const resetPortal = portal.reset;
  useEffect(() => {
    if (!data.salesEnabled) return;
    const shown = (event: PageTransitionEvent) => event.persisted && resetPortal();
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, [resetPortal, data.salesEnabled]);

  useEffect(() => {
    if (answered) toast({ id: 'subscription', message: t(`studio.${answered}`) });
  }, [answered, t, toast]);

  const refused = checkout.closed || [change.error, cancel.error, portal.error].some(salesDisabled);
  const selling = data.salesEnabled && !refused;
  // The pressed button goes away with the sales: the notice that replaces it takes the focus.
  const notice = useSalesNoticeFocus<HTMLDivElement>(refused || (!selling && checkout.busy));
  const returned = selling ? data.payments.find((p) => p.requestId === checkoutId) : undefined;
  const openPage = checkout.conflict?.open ?? null;
  const wanted = checkout.conflict?.wanted;
  const priceText = (planKey: string, every: string, code: string) => {
    const price = priceOf(
      data.plans.find((p) => p.key === planKey),
      every,
      code,
    );
    return price ? formatAmount(price.amountMinor, price.currency, locale) : code;
  };

  const date = (iso: string) => longDate(iso.slice(0, 10), locale);
  const dateLine = () => {
    if (!sub?.currentPeriodEnd || !sub.active) return null;
    if (sub.status === 'scheduled_cancel') {
      return t('studio.ends', { date: date(sub.currentPeriodEnd) });
    }
    if (sub.status === 'past_due') {
      const until = new Date(
        Date.parse(sub.currentPeriodEnd) + LIMITS.subscriptionPastDueGraceDays * 86_400_000,
      );
      return t(selling ? 'studio.grace' : 'studio.graceClosed', {
        date: date(until.toISOString()),
      });
    }
    return t('studio.renews', { date: date(sub.currentPeriodEnd) });
  };
  const line = dateLine();
  const paid =
    selling && sub && !ended ? priceOf(currentOffer, sub.interval, sub.currency) : undefined;

  const usage = [
    {
      key: 'weddings',
      used: data.usage.activeWeddings,
      limit: inForce?.limits.maxActiveWeddings,
    },
    { key: 'team', used: data.usage.members, limit: inForce?.limits.teamSize },
  ] as const;

  const sentence = (item: Consequence, next: PlanOfferDto) =>
    item.key === 'halls' || item.key === 'brand'
      ? t(`studio.change.${item.key}`)
      : t(`studio.change.${item.key}`, {
          used: item.used,
          limit: item.limit,
          count: item.count,
          plan: t(`plans.${next.key}`),
        });
  const changes = target ? consequences(currentOffer, target, data.usage, brandingOn) : [];
  const nextPrice = target ? priceOf(target, interval, currency) : undefined;
  // The plan stays and only how it is paid changes: a "move to Pro?" would say nothing.
  const samePlan = target !== null && single?.planKey === target.key;

  return (
    <>
      {back ? (
        <p className="mb-3">
          <TextLink href={`/studio/${back}`}>{t('backTo', { section: nav(back) })}</TextLink>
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
        paidText={t('return.paidStudio', {
          plan: returned ? t(`plans.${returned.planKey}`) : '',
        })}
      />
      <PaymentNotices
        payments={data.payments}
        held={data.heldPayment}
        returnedId={returned?.requestId ?? null}
        covered={data.subscriptions.some((s) => s.active)}
        supportEmail={supportEmail}
        audience="studio"
      />
      {!selling ? (
        <Notice ref={notice} role="status" tabIndex={-1} className="mb-6">
          {t('sales.studio')}
        </Notice>
      ) : null}
      {selling && asked ? (
        <Notice role="status" className="mb-6">
          {t(patient ? 'studio.pending' : 'studio.pendingSlow')}
        </Notice>
      ) : null}

      <section
        data-studio-billing
        aria-labelledby="current-title"
        className="mb-10 border-b border-line-strong pb-6"
      >
        <h2 id="current-title" className="text-caption text-text-muted">
          {t('studio.current')}
        </h2>
        {sub ? (
          <>
            <p className="flex flex-wrap items-center gap-3">
              <span className="font-display text-display-s">{t(`plans.${sub.planKey}`)}</span>
              <Badge tone={TONES[sub.status] ?? 'neutral'}>
                {t(`studio.status.${sub.status}`)}
              </Badge>
            </p>
            {paid ? (
              <p className="tabular-nums">{label(paid.amountMinor, paid.currency, sub.interval)}</p>
            ) : null}
            {line ? <p className="text-text-secondary">{line}</p> : null}
            {next && sub.currentPeriodEnd ? (
              <p className="mt-2 max-w-2xl text-text-secondary">
                {t('studio.after', {
                  plan: t(`plans.${next.planKey}`),
                  date: date(sub.currentPeriodEnd),
                })}
              </p>
            ) : null}
            {sub.status === 'incomplete' && !data.heldPayment ? (
              <p className="text-text-secondary">{t('studio.incomplete')}</p>
            ) : null}
            {selling && sub.status === 'scheduled_cancel' && owner && charged.length === 0 ? (
              <p className="mt-2 max-w-2xl text-small text-text-muted">{t('studio.resume')}</p>
            ) : null}
          </>
        ) : (
          <>
            <p className="font-display text-display-s">{t('studio.none')}</p>
            {selling ? (
              <p className="max-w-2xl text-text-secondary">{t('studio.noneBody')}</p>
            ) : null}
          </>
        )}
        {charged.length > 1 ? (
          <Notice tone="warn" role="status" className="mt-4 max-w-2xl">
            <p>{t(selling ? 'studio.multiple' : 'studio.multipleClosed')}</p>
            <ul className="mt-1">
              {data.subscriptions.map((s, index) => (
                <li key={index}>
                  {t('studio.listed', {
                    plan: t(`plans.${s.planKey}`),
                    status: t(`studio.status.${s.status}`),
                  })}
                </li>
              ))}
            </ul>
          </Notice>
        ) : null}
        {selling && owner && (data.portalAvailable || cancellable.length > 0) ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {data.portalAvailable ? (
              <Button
                icon={ExternalLink}
                loading={portal.isPending || portal.isSuccess}
                onClick={() => portal.mutate()}
              >
                {t('studio.portal')}
              </Button>
            ) : null}
            {cancellable.length > 0 && asked?.kind !== 'cancelled' ? (
              <ConfirmDialog
                trigger={<Button variant="destructive">{t('studio.cancel.button')}</Button>}
                title={t('studio.cancel.title')}
                description={
                  <>
                    {sub?.currentPeriodEnd && sub.active
                      ? t('studio.cancel.body', {
                          date: date(sub.currentPeriodEnd),
                          days: LIMITS.studioGraceDaysAfterWedding,
                        })
                      : t('studio.cancel.bodyNoDate', { days: LIMITS.studioGraceDaysAfterWedding })}
                    {brandingOn && inForce?.features.studioBranding
                      ? ` ${t('studio.cancel.brand')}`
                      : ''}{' '}
                    {t('studio.cancel.kept')}
                  </>
                }
                confirmLabel={t('studio.cancel.confirm')}
                cancelLabel={t('studio.cancel.keep')}
                onConfirm={() => cancel.mutateAsync()}
              />
            ) : null}
            {data.portalAvailable ? (
              <p className="w-full text-small text-text-muted">{t('studio.portalHint')}</p>
            ) : null}
          </div>
        ) : null}
        {owner || !selling ? null : (
          <Notice className="mt-4 max-w-2xl">{t('studio.ownerOnly')}</Notice>
        )}
      </section>

      <section aria-labelledby="usage-title" className="mb-10">
        <SectionHeading id="usage-title" title={t('studio.usage')} />
        <dl className="max-w-md border-t border-line-strong">
          {usage.map((row) => (
            <div key={row.key} className="flex justify-between gap-4 border-b border-line py-2.5">
              <dt>{t(`studio.${row.key}`)}</dt>
              <dd className="tabular-nums">
                {row.limit === undefined
                  ? row.used
                  : row.limit === null
                    ? t('studio.noLimit', { used: row.used })
                    : t('studio.of', { used: row.used, limit: row.limit })}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {selling ? (
        <section aria-labelledby="plans-title">
          <SectionHeading id="plans-title" title={t('studio.plansTitle')} />
          {data.annualBilling ? (
            <div className="mb-4">
              <Segmented
                label={t('studio.interval')}
                value={interval}
                onValueChange={setEvery}
                options={[
                  { value: 'month', label: t('studio.monthly') },
                  { value: 'year', label: t('studio.yearly') },
                ]}
              />
            </div>
          ) : null}
          {checkout.error ? <InlineError className="mb-4">{checkout.error}</InlineError> : null}
          {single && !settled && owner && !heldUp ? (
            <Notice className="mb-4">{t('studio.settleFirst')}</Notice>
          ) : null}
          <ul className="grid gap-4 md:grid-cols-3">
            {data.plans.map((offer) => {
              const price = priceOf(offer, interval, currency);
              const isCurrent = single?.planKey === offer.key && single.interval === interval;
              const name = t(`plans.${offer.key}`);
              const { maxActiveWeddings, teamSize } = offer.limits;
              const facts = [
                maxActiveWeddings === null
                  ? t('studio.planWeddingsUnlimited')
                  : t('studio.planWeddings', { limit: maxActiveWeddings }),
                ...(teamSize === null
                  ? []
                  : [
                      teamSize === 1
                        ? t('studio.planTeamOne')
                        : t('studio.planTeam', { limit: teamSize }),
                    ]),
                t('studio.planCouples'),
                ...(offer.features.hallTemplates ? [t('studio.planHalls')] : []),
                ...(brandingOn && offer.features.studioBranding ? [t('studio.planBrand')] : []),
                ...(brandingOn && offer.features.hidePoweredBy
                  ? [t('studio.planNoPoweredBy')]
                  : []),
              ];
              return (
                <li
                  key={offer.key}
                  className="flex flex-col rounded-l border border-line-strong bg-surface p-4"
                >
                  <p className="flex items-center justify-between gap-2">
                    <span className="font-display text-display-s">{name}</span>
                    {next && offer.key === sub?.planKey ? (
                      <Badge tone="ok">{t('studio.currentBadge')}</Badge>
                    ) : isCurrent ? (
                      <Badge tone={heldUp ? 'warn' : next ? 'neutral' : 'ok'}>
                        {t(
                          heldUp
                            ? 'history.status.held'
                            : next
                              ? 'studio.nextBadge'
                              : 'studio.currentBadge',
                        )}
                      </Badge>
                    ) : null}
                  </p>
                  <p className="mt-1 tabular-nums">
                    {price
                      ? label(price.amountMinor, price.currency, interval)
                      : t('sales.noPrice')}
                  </p>
                  <ul className="mt-3 mb-4 grid gap-1 text-small text-text-secondary">
                    {facts.map((fact) => (
                      <li key={fact}>{fact}</li>
                    ))}
                  </ul>
                  {/* A plan still in force is not sold again. */}
                  {!owner ||
                  !price ||
                  isCurrent ||
                  (next && offer.key === sub?.planKey) ||
                  charged.length > 1 ||
                  heldUp ? null : single ? (
                    <Button
                      block
                      className="mt-auto"
                      disabled={!settled || asked !== null}
                      onClick={() => {
                        change.reset();
                        setTarget(offer);
                      }}
                    >
                      {single.planKey === offer.key
                        ? t('studio.switchInterval')
                        : t('studio.switch', { plan: name })}
                    </Button>
                  ) : (
                    <Button
                      block
                      className="mt-auto"
                      variant={offer.key === 'studio_pro' ? 'primary' : 'secondary'}
                      loading={checkout.busy}
                      onClick={() => {
                        rememberOrigin(studioId, back);
                        checkout.start({ planKey: offer.key, interval, currency: price.currency });
                      }}
                    >
                      {t('studio.subscribe', { plan: name })}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {owner ? <PaymentHistory payments={data.payments} timeZone={timeZone} /> : null}

      {selling ? (
        <Dialog
          open={target !== null}
          onOpenChange={(open) => !open && !change.isPending && setTarget(null)}
          title={
            !target
              ? ''
              : samePlan
                ? t(`studio.change.${interval}Title`)
                : t('studio.change.title', { plan: t(`plans.${target.key}`) })
          }
          description={t('studio.change.now')}
          footer={
            <>
              <Button disabled={change.isPending} onClick={() => setTarget(null)}>
                {t('studio.cancel.keep')}
              </Button>
              <Button
                variant="primary"
                loading={change.isPending}
                onClick={() => target && change.mutate(target.key)}
              >
                {!target
                  ? ''
                  : samePlan
                    ? t('studio.switchInterval')
                    : t('studio.change.confirm', { plan: t(`plans.${target.key}`) })}
              </Button>
            </>
          }
        >
          {target ? (
            <>
              {nextPrice ? (
                <p className="font-medium tabular-nums">
                  {t('studio.change.then', {
                    price: label(nextPrice.amountMinor, nextPrice.currency, interval),
                  })}
                </p>
              ) : null}
              <h3 className="mt-3 text-small text-text-secondary">{t('studio.change.data')}</h3>
              <ul className="mt-1 grid gap-2 text-small">
                {(changes.length > 0
                  ? changes.map((item) => sentence(item, target))
                  : [t('studio.change.fits')]
                ).map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}
          {change.error ? (
            <InlineError className="mt-3">
              {change.error instanceof ApiError && change.error.code === 'unavailable'
                ? t('errors.providerDown')
                : problem(change.error)}
            </InlineError>
          ) : null}
        </Dialog>
      ) : null}

      {selling && openPage ? (
        <CheckoutOpenDialog
          open={openPage}
          openPlan={t(`plans.${openPage.planKey}`)}
          openPrice={priceText(openPage.planKey, openPage.interval, openPage.currency)}
          nextPrice={wanted ? priceText(wanted.planKey!, wanted.interval!, wanted.currency) : ''}
          onReplace={() => wanted && checkout.start({ ...wanted, replace: true })}
          onClose={checkout.dismiss}
        />
      ) : null}
    </>
  );
}
