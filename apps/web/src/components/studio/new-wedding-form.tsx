'use client';

import { useQueryClient } from '@tanstack/react-query';
import { LOCALES, type Locale } from '@wp/config/locales';
import type { HallDto } from '@wp/core/contracts/halls';
import type { WeddingSummaryDto } from '@wp/core/contracts/wedding';
import { suggestForCity } from '@wp/core/guests/cities';
import type { Currency } from '@wp/core/money';
import { isArchived, isLocalDate } from '@wp/core/time';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useSalesNotice } from '@/components/billing/sales-notice';
import { StudioPlanLink } from '@/components/billing/studio-plan-link';
import { EmailForm } from '@/components/access/email-form';
import { useProblemText } from '@/components/access/problem-text';
import { Button, ButtonLink } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DateField, TimeField } from '@/components/ui/date-time';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { useHydrated } from '@/components/ui/use-media-query';
import { CitySuggestions } from '@/components/wedding/city-suggestions';
import {
  emptyDraft,
  PRESETS,
  toInput,
  type EventDraft,
  type Preset,
  type WizardDraft,
} from '@/components/wedding/wizard/draft';
import { ZoneFields } from '@/components/wedding/zone-fields';
import { api } from '@/lib/api/client';
import { LOCALE_NAMES } from '@/lib/locales';
import { HallThumbnail } from './halls/thumbnail';

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="grid min-w-0 gap-3 border-t border-line-strong py-5">
      <legend className="float-left mb-1 w-full font-display text-display-s">{title}</legend>
      {children}
    </fieldset>
  );
}

/** Right after creation: the moment the organiser has the couple's address at hand. */
function Created({ wedding, couple }: { wedding: WeddingSummaryDto; couple: string }) {
  const t = useTranslations('studio.newWedding');
  const invites = useTranslations('access.invites');
  const partners = useTranslations('access.partners');
  const [sent, setSent] = useState<string | null>(null);
  return (
    <div className="max-w-md">
      <h1 className="font-display text-display-l">{t('createdTitle')}</h1>
      <p className="mt-1 mb-6 text-text-muted">{t('createdBody', { couple })}</p>
      {sent ? (
        <Notice tone="ok" role="status" className="mb-6">
          {invites('sent', { email: sent })}
        </Notice>
      ) : (
        <EmailForm
          autoFocus
          label={partners('coupleEmail')}
          hint={invites('hint')}
          submitLabel={partners('inviteCouple')}
          onSubmit={async (email) => {
            await api(`/weddings/${wedding.id}/team/invites`, {
              method: 'POST',
              body: { kind: 'couple', email },
            });
            setSent(email);
          }}
        />
      )}
      <div className="mt-6 flex flex-wrap gap-2 border-t border-line pt-4">
        <ButtonLink href={`/app/w/${wedding.id}/overview`} variant={sent ? 'primary' : 'secondary'}>
          {t('open')}
        </ButtonLink>
        <ButtonLink href="/studio/weddings" variant="quiet">
          {t(sent ? 'back' : 'later')}
        </ButtonLink>
      </div>
    </div>
  );
}

export function NewWeddingForm({
  studioId,
  halls,
  quota,
  blocked,
}: {
  studioId: string;
  /** Empty when the plan has no templates. */
  halls: readonly HallDto[];
  quota: { used: number; limit: number } | null;
  blocked: 'held' | 'lapsed' | 'seat' | 'limit' | null;
}) {
  const t = useTranslations('studio.newWedding');
  const notice = useSalesNotice();
  const events = useTranslations('events.kind');
  const locale = useLocale() as Locale;
  const problem = useProblemText();
  const client = useQueryClient();
  const hydrated = useHydrated();
  const form = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState<WizardDraft>(() => emptyDraft(locale));
  const [hallId, setHallId] = useState('none');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [created, setCreated] = useState<WeddingSummaryDto | null>(null);

  const set = <K extends keyof WizardDraft>(key: K, value: WizardDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const setEvent = (preset: Preset, patch: Partial<EventDraft>) =>
    setDraft((current) => ({
      ...current,
      events: { ...current.events, [preset]: { ...current.events[preset], ...patch } },
    }));
  const suggested = suggestForCity(draft.city, locale);
  const zone = {
    timezone: draft.timezone || suggested.timezone,
    currency: (draft.currency || suggested.currency) as Currency,
  };
  const hall = halls.find((item) => item.id === hallId);

  if (created) {
    return (
      <Created wedding={created} couple={`${created.partner1Name} & ${created.partner2Name}`} />
    );
  }
  // A form nobody can send would only waste the typing.
  if (blocked) {
    return (
      <>
        <PageHeader title={t('title')} />
        <Notice
          tone="warn"
          role="status"
          className="mb-6 max-w-xl"
          // The cabinet's banner already says why nothing can be bought.
          action={notice ? null : <StudioPlanLink from="weddings" />}
        >
          {t(notice && blocked === 'limit' ? 'limitClosed' : blocked)}
        </Notice>
        <ButtonLink href="/studio/weddings">{t('back')}</ButtonLink>
      </>
    );
  }
  const past = isLocalDate(draft.date) && isArchived(draft.date, zone.timezone, new Date());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setTried(true);
    setFailure(null);
    const incomplete =
      !draft.partner1.trim() ||
      !draft.partner2.trim() ||
      !draft.date ||
      past ||
      !draft.city.trim() ||
      draft.locales.length === 0 ||
      PRESETS.some((p) => draft.events[p].on && !draft.events[p].time);
    if (incomplete) {
      requestAnimationFrame(() =>
        form.current?.querySelector<HTMLElement>('[aria-invalid]')?.focus(),
      );
      return;
    }
    setBusy(true);
    try {
      const wedding = await api<WeddingSummaryDto>(`/studios/${studioId}/weddings`, {
        method: 'POST',
        body: { ...toInput(draft, zone), hallTemplateId: hall?.id },
      });
      // The dashboard keeps its list for a while; it has a new row now.
      void client.invalidateQueries({ queryKey: ['studio', studioId, 'weddings'] });
      setCreated(wedding);
      window.scrollTo({ top: 0 });
    } catch (error) {
      setFailure(problem(error));
      setBusy(false);
    }
  };
  const error = (bad: boolean, message: string) => (tried && bad ? message : null);

  return (
    <>
      <PageHeader
        title={t('title')}
        description={
          quota ? t('quota', { used: quota.used, limit: quota.limit }) : t('description')
        }
      />
      <form
        ref={form}
        onSubmit={(event) => void submit(event)}
        method="post"
        noValidate
        className="max-w-xl"
      >
        <Part title={t('couple')}>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label={t('first')} error={error(!draft.partner1.trim(), t('nameMissing'))}>
              <Input
                value={draft.partner1}
                maxLength={80}
                autoComplete="off"
                autoCapitalize="words"
                onChange={(e) => set('partner1', e.target.value)}
              />
            </Field>
            <Field label={t('second')} error={error(!draft.partner2.trim(), t('nameMissing'))}>
              <Input
                value={draft.partner2}
                maxLength={80}
                autoComplete="off"
                autoCapitalize="words"
                onChange={(e) => set('partner2', e.target.value)}
              />
            </Field>
          </div>
        </Part>

        <Part title={t('whenWhere')}>
          <div className="grid items-start gap-3 md:grid-cols-2">
            <Field
              label={t('date')}
              error={error(!draft.date, t('dateMissing')) ?? (past ? t('datePast') : null)}
            >
              <DateField value={draft.date} onChange={(e) => set('date', e.target.value)} />
            </Field>
            <Field label={t('city')} error={error(!draft.city.trim(), t('cityMissing'))}>
              <Input
                value={draft.city}
                maxLength={80}
                autoComplete="off"
                onChange={(e) => set('city', e.target.value)}
              />
            </Field>
          </div>
          <CitySuggestions value={draft.city} onPick={(city) => set('city', city)} />
          {draft.city.trim() ? (
            <ZoneFields
              timezone={zone.timezone}
              currency={zone.currency}
              onTimezone={(value) => set('timezone', value)}
              onCurrency={(value) => set('currency', value)}
            />
          ) : null}
        </Part>

        <Part title={t('events')}>
          <ul>
            {PRESETS.map((preset) => {
              const item = draft.events[preset];
              return (
                <li
                  key={preset}
                  className="flex flex-wrap items-start justify-between gap-x-4 border-b border-line last:border-b-0"
                >
                  <Checkbox
                    className="min-h-11 flex-1 py-3"
                    label={events(preset)}
                    checked={item.on}
                    onChange={(e) => setEvent(preset, { on: e.target.checked })}
                  />
                  {item.on ? (
                    <Field
                      label={
                        <span className="sr-only">{t('timeOf', { event: events(preset) })}</span>
                      }
                      error={error(!item.time, t('timeMissing'))}
                      className="!gap-0 py-1.5"
                    >
                      <TimeField
                        value={item.time}
                        onChange={(e) => setEvent(preset, { time: e.target.value })}
                      />
                    </Field>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p className="text-caption text-text-muted">{t('eventsHint')}</p>
        </Part>

        <Part title={t('languages')}>
          <div className="flex flex-wrap gap-x-6">
            {LOCALES.map((value) => (
              <Checkbox
                key={value}
                label={<span lang={value}>{LOCALE_NAMES[value].name}</span>}
                checked={draft.locales.includes(value)}
                invalid={tried && draft.locales.length === 0}
                onChange={(e) => {
                  const next = LOCALES.filter((l) =>
                    l === value ? e.target.checked : draft.locales.includes(l),
                  );
                  setDraft((current) => ({
                    ...current,
                    locales: next,
                    defaultLocale: next.includes(current.defaultLocale)
                      ? current.defaultLocale
                      : (next[0] ?? current.defaultLocale),
                  }));
                }}
              />
            ))}
          </div>
          {tried && draft.locales.length === 0 ? (
            <p role="alert" className="text-caption text-danger">
              {t('languagesMissing')}
            </p>
          ) : null}
          {draft.locales.length > 1 ? (
            <Field label={t('mainLanguage')} className="max-w-60">
              <Select
                value={draft.defaultLocale}
                onValueChange={(value) => set('defaultLocale', value as Locale)}
                options={draft.locales.map((value) => ({
                  value,
                  label: LOCALE_NAMES[value].name,
                }))}
              />
            </Field>
          ) : null}
        </Part>

        {halls.length > 0 ? (
          <Part title={t('hall')}>
            <Field label={t('template')} hint={t('templateHint')}>
              <Select
                value={hallId}
                onValueChange={setHallId}
                options={[
                  { value: 'none', label: t('noTemplate') },
                  ...halls.map((item) => ({ value: item.id, label: item.name })),
                ]}
              />
            </Field>
            {hall ? (
              <div className="h-52 border border-line bg-surface p-2">
                <HallThumbnail {...hall} label={t('planOf', { name: hall.name })} />
              </div>
            ) : null}
          </Part>
        ) : null}

        {failure ? <InlineError className="mb-4">{failure}</InlineError> : null}
        <div className="flex flex-wrap gap-2 border-t border-line-strong pt-4">
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!hydrated}>
            {t('submit')}
          </Button>
          <ButtonLink href="/studio/weddings" variant="quiet" size="lg">
            {t('cancel')}
          </ButtonLink>
        </div>
      </form>
    </>
  );
}
