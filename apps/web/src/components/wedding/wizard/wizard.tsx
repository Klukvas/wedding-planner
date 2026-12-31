'use client';

import { useMutation } from '@tanstack/react-query';
import { LOCALES, type Locale } from '@wp/config/locales';
import type { WeddingSummaryDto } from '@wp/core/contracts/wedding';
import { suggestForCity } from '@wp/core/guests/cities';
import type { Currency } from '@wp/core/money';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cx } from '@/components/ui/cx';
import { DateField, TimeField } from '@/components/ui/date-time';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { RadioGroup } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/ui/use-media-query';
import { api } from '@/lib/api/client';
import { longDateWithWeekday } from '@/lib/format';
import { LOCALE_NAMES } from '@/lib/locales';
import { useErrorText } from '@/lib/query/use-error-text';
import { forgetStart, readStart } from '@/lib/start-wedding';
import { CitySuggestions } from '../city-suggestions';
import { ZoneFields } from '../zone-fields';
import {
  mergeStart,
  PRESETS,
  restoreDraft,
  STEPS,
  storageKey,
  toInput,
  type EventDraft,
  type Preset,
  type WizardDraft,
} from './draft';
import { MiniCard, MiniStrip, type MiniCardProps } from './mini-card';

const STEP = 'wpStep';
const withStep = (step: number) => ({
  ...(window.history.state as object | null),
  [STEP]: step,
});
const stepInHistory = (): number | null =>
  (window.history.state as { wpStep?: number } | null)?.[STEP] ?? null;

/** Dates further back than this would create a wedding that is already in the archive. */
const earliestDate = () => new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);

function Question({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="transition-[opacity,translate] duration-(--duration-sheet) ease-spring-standard starting:translate-y-2 starting:opacity-0">
      <h1 className="font-display text-display-xl-mobile md:text-display-l">{title}</h1>
      {hint ? <p className="mt-2 text-body-touch text-text-muted">{hint}</p> : null}
      <div className="mt-6 grid gap-4">{children}</div>
    </div>
  );
}

function Wizard({ userId }: { userId: string }) {
  const t = useTranslations('wedding.wizard');
  const events = useTranslations('events.kind');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const errorText = useErrorText();
  // Read, not taken: StrictMode runs this twice and both runs must see the card's values.
  const [draft, setDraft] = useState<WizardDraft>(() =>
    mergeStart(restoreDraft(window.localStorage.getItem(storageKey(userId)), locale), readStart()),
  );
  // Once committed the values live in this state and in the draft below; the tab copy can go.
  useEffect(forgetStart, []);
  const [tried, setTried] = useState(false);
  const [created, setCreated] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const { step } = draft;

  useEffect(() => {
    if (created) return;
    try {
      window.localStorage.setItem(storageKey(userId), JSON.stringify(draft));
    } catch {
      // Private mode without storage: the draft lives only as long as the page.
    }
  }, [draft, userId, created]);

  const pushed = useRef(0);
  const firstStep = useRef(step);
  useEffect(() => {
    window.history.replaceState(withStep(firstStep.current), '');
    const onPop = () => {
      const at = stepInHistory();
      if (at === null) return;
      setTried(false);
      setDraft((current) => ({ ...current, step: at }));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // With a keyboard the cursor follows the question; a phone keyboard stays down until asked.
  useEffect(() => {
    if (!window.matchMedia('(pointer: fine)').matches) return;
    form.current?.querySelector<HTMLElement>('input:not([type="hidden"])')?.focus();
  }, [step]);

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

  const create = useMutation({
    meta: { silent: true },
    mutationFn: () =>
      api<WeddingSummaryDto>('/weddings', { method: 'POST', body: toInput(draft, zone) }),
    onSuccess: (wedding) => {
      setCreated(true);
      window.localStorage.removeItem(storageKey(userId));
      router.push(`/app/w/${wedding.id}/overview`);
      router.refresh();
    },
  });

  const missing: Record<(typeof STEPS)[number], boolean> = {
    names: !draft.partner1.trim() || !draft.partner2.trim(),
    date: !draft.date || draft.date < earliestDate(),
    city: !draft.city.trim(),
    events: PRESETS.some((p) => draft.events[p].on && !draft.events[p].time),
    languages: draft.locales.length === 0,
  };
  const name = STEPS[step]!;
  const last = step === STEPS.length - 1;

  const show = (next: number) => {
    setTried(false);
    create.reset();
    set('step', next);
    window.scrollTo({ top: 0 });
  };
  const go = (next: number) => {
    // Each step is its own history entry, so the phone's back button walks the questions.
    pushed.current += 1;
    window.history.pushState(withStep(next), '');
    show(next);
  };
  const back = () => {
    // A restored draft can start past the first question with no entry to go back to.
    if (stepInHistory() === step && pushed.current > 0) window.history.back();
    else {
      window.history.replaceState(withStep(step - 1), '');
      show(step - 1);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (missing[name]) {
      setTried(true);
      requestAnimationFrame(() =>
        form.current?.querySelector<HTMLElement>('[aria-invalid]')?.focus(),
      );
      return;
    }
    if (!last) return go(step + 1);
    // A restored draft may skip past a question that is no longer answered.
    const gap = STEPS.findIndex((s) => missing[s]);
    if (gap >= 0) {
      go(gap);
      setTried(true);
    } else if (!create.isPending) create.mutate();
  };

  const card: MiniCardProps = {
    partner1: draft.partner1,
    partner2: draft.partner2,
    date: draft.date,
    city: draft.city,
    time: draft.events.ceremony.on && step >= 3 ? draft.events.ceremony.time : '',
    locale: draft.defaultLocale,
  };
  const error = (bad: boolean, message: string) => (tried && bad ? message : null);

  return (
    <div className="lg:grid lg:min-h-[calc(100dvh-64px)] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="mx-auto w-full max-w-130 px-4 pt-4 pb-28 md:px-10 md:pt-10 md:pb-12">
        <div
          role="progressbar"
          aria-label={t('progress', { step: step + 1, total: STEPS.length })}
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
          aria-valuenow={step + 1}
          className="flex gap-1"
        >
          {STEPS.map((s, index) => (
            <span
              key={s}
              className={cx(
                'h-0.75 flex-1 transition-colors duration-(--duration-standard)',
                index <= step ? 'bg-accent' : 'bg-line',
              )}
            />
          ))}
        </div>
        <p className="mt-2 mb-6 text-caption text-text-muted tabular-nums">
          {t('progress', { step: step + 1, total: STEPS.length })}
        </p>
        <div className="mb-6 lg:hidden">
          <MiniStrip {...card} />
        </div>

        <form ref={form} onSubmit={submit} method="post" noValidate>
          {name === 'names' ? (
            <Question key={name} title={t('names.title')} hint={t('names.hint')}>
              <Field
                label={t('names.first')}
                error={error(!draft.partner1.trim(), t('names.missing'))}
              >
                <Input
                  value={draft.partner1}
                  onChange={(e) => set('partner1', e.target.value)}
                  maxLength={80}
                  autoCapitalize="words"
                  autoComplete="off"
                  enterKeyHint="next"
                />
              </Field>
              <Field
                label={t('names.second')}
                error={error(!draft.partner2.trim(), t('names.missing'))}
              >
                <Input
                  value={draft.partner2}
                  onChange={(e) => set('partner2', e.target.value)}
                  maxLength={80}
                  autoCapitalize="words"
                  autoComplete="off"
                  enterKeyHint="next"
                />
              </Field>
            </Question>
          ) : null}

          {name === 'date' ? (
            <Question key={name} title={t('date.title')} hint={t('date.hint')}>
              <Field
                label={t('date.label')}
                hint={draft.date ? longDateWithWeekday(draft.date, locale) : null}
                error={error(missing.date, t(draft.date ? 'date.past' : 'date.missing'))}
              >
                <DateField
                  value={draft.date}
                  min={earliestDate()}
                  onChange={(e) => set('date', e.target.value)}
                />
              </Field>
            </Question>
          ) : null}

          {name === 'city' ? (
            <Question key={name} title={t('city.title')} hint={t('city.hint')}>
              <Field label={t('city.label')} error={error(missing.city, t('city.missing'))}>
                <Input
                  value={draft.city}
                  onChange={(e) => set('city', e.target.value)}
                  maxLength={80}
                  autoComplete="off"
                  enterKeyHint="next"
                />
              </Field>
              <CitySuggestions value={draft.city} onPick={(city) => set('city', city)} />
              {draft.city.trim() ? (
                <ZoneFields
                  timezone={zone.timezone}
                  currency={zone.currency}
                  onTimezone={(value) => set('timezone', value)}
                  onCurrency={(value) => set('currency', value)}
                />
              ) : null}
            </Question>
          ) : null}

          {name === 'events' ? (
            <Question key={name} title={t('events.title')} hint={t('events.hint')}>
              <ul className="border-t border-line-strong">
                {PRESETS.map((preset) => {
                  const item = draft.events[preset];
                  return (
                    <li key={preset} className="border-b border-line py-1">
                      <Checkbox
                        label={
                          <span className="text-body-touch font-medium">{events(preset)}</span>
                        }
                        hint={t(`events.about.${preset}`)}
                        checked={item.on}
                        onChange={(e) => setEvent(preset, { on: e.target.checked })}
                      />
                      {item.on ? (
                        <div className="grid gap-3 pt-1 pb-3 pl-7 transition-[opacity,translate] duration-(--duration-standard) starting:-translate-y-1 starting:opacity-0">
                          <div className="grid gap-3 min-[420px]:grid-cols-[8rem_minmax(0,1fr)]">
                            <Field
                              label={t('events.time')}
                              error={error(!item.time, t('events.timeMissing'))}
                            >
                              <TimeField
                                value={item.time}
                                onChange={(e) => setEvent(preset, { time: e.target.value })}
                              />
                            </Field>
                            <Field label={t('events.venue')} optional>
                              <Input
                                value={item.venue}
                                onChange={(e) => setEvent(preset, { venue: e.target.value })}
                                maxLength={160}
                              />
                            </Field>
                          </div>
                          <Field label={t('events.address')} optional>
                            <Input
                              value={item.address}
                              onChange={(e) => setEvent(preset, { address: e.target.value })}
                              maxLength={300}
                              autoComplete="off"
                            />
                          </Field>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </Question>
          ) : null}

          {name === 'languages' ? (
            <Question key={name} title={t('languages.title')} hint={t('languages.hint')}>
              <fieldset>
                <legend className="mb-1 text-small text-text-secondary">
                  {t('languages.label')}
                </legend>
                {LOCALES.map((value) => (
                  <Checkbox
                    key={value}
                    label={<span lang={value}>{LOCALE_NAMES[value].name}</span>}
                    checked={draft.locales.includes(value)}
                    invalid={tried && missing.languages}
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
                {tried && missing.languages ? (
                  <p role="alert" className="text-caption text-danger">
                    {t('languages.missing')}
                  </p>
                ) : null}
              </fieldset>
              {draft.locales.length > 1 ? (
                <RadioGroup<Locale>
                  legend={t('languages.main')}
                  value={draft.defaultLocale}
                  onValueChange={(value) => set('defaultLocale', value)}
                  options={draft.locales.map((value) => ({
                    value,
                    label: LOCALE_NAMES[value].name,
                  }))}
                />
              ) : null}
            </Question>
          ) : null}

          {create.error ? (
            <InlineError className="mt-4">{errorText(create.error)}</InlineError>
          ) : null}

          <div className="fixed inset-x-0 bottom-0 z-10 flex gap-2 border-t border-line bg-bg px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] md:static md:mt-8 md:border-0 md:p-0">
            {step > 0 ? (
              <Button size="lg" icon={ArrowLeft} onClick={back}>
                {t('back')}
              </Button>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="ml-auto max-md:flex-1"
              loading={create.isPending || created}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                {t(last ? 'finish' : 'next')}
                {last ? null : <ArrowRight size={16} aria-hidden="true" />}
              </span>
            </Button>
          </div>
        </form>
      </div>

      <aside className="tone-hero hidden items-center justify-center p-10 lg:flex">
        <MiniCard {...card} />
      </aside>
    </div>
  );
}

/** The draft lives in this browser, so the form appears once the browser is in charge. */
export function WeddingWizard({ userId }: { userId: string }) {
  const hydrated = useHydrated();
  if (hydrated) return <Wizard userId={userId} />;
  return (
    <div className="mx-auto w-full max-w-130 px-4 pt-10 md:px-10">
      <Skeleton className="h-1 w-full" />
      <Skeleton className="mt-12 h-11 w-64 max-w-full" />
      <Skeleton className="mt-8 h-11 w-full" />
      <Skeleton className="mt-4 h-11 w-full" />
    </div>
  );
}
