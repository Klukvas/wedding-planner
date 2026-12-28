'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LOCALES, type Locale } from '@wp/config/locales';
import type {
  RescheduleWeddingInput,
  UpdateWeddingInput,
  WeddingSettingsDto,
} from '@wp/core/contracts/wedding';
import type { Currency } from '@wp/core/money';
import { CalendarDays } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DateField } from '@/components/ui/date-time';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { RadioGroup } from '@/components/ui/radio-group';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { longDate, longDateWithWeekday } from '@/lib/format';
import { LOCALE_NAMES } from '@/lib/locales';
import { refreshEvents } from '@/lib/query/day-plan';
import { readDraft, useDraft } from '@/lib/query/draft';
import { useErrorText } from '@/lib/query/use-error-text';
import { useUnsavedChanges } from '@/lib/unsaved';
import { CitySuggestions } from './city-suggestions';
import { timezoneOptions, ZoneFields } from './zone-fields';

function Block({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <section
      id={id}
      className="grid scroll-mt-4 grid-cols-1 gap-3 border-t border-line py-6 wrap-anywhere first:border-t-0 first:pt-0 md:grid-cols-[200px_minmax(0,460px)] md:gap-8"
    >
      <h2 className="font-display text-display-s">{title}</h2>
      <div className="grid justify-items-start gap-4 [&>*]:max-w-full">{children}</div>
    </section>
  );
}

/** One band of fields with its own save button; saving one never touches the others. */
function useSection<T>(
  weddingId: string,
  name: string,
  initial: T,
  toBody: (value: T) => UpdateWeddingInput,
) {
  const common = useTranslations('common');
  const router = useRouter();
  const toast = useToast();
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);
  useUnsavedChanges(dirty);
  // Read after mount: the server renders the stored values.
  const draftKey = `settings:${weddingId}:${name}`;
  useEffect(() => {
    const draft = readDraft<T>(draftKey);
    if (draft) queueMicrotask(() => setValue(draft));
  }, [draftKey]);
  const forget = useDraft(draftKey, value, dirty);
  const save = useMutation({
    meta: { silent: true },
    mutationFn: (next: T) =>
      api(`/weddings/${weddingId}/settings`, { method: 'PATCH', body: toBody(next) }),
    onSuccess: (_data, next) => {
      setSaved(next);
      forget();
      toast({ message: common('saved') });
      router.refresh();
    },
  });
  const set = (patch: Partial<T>) => setValue((current) => ({ ...current, ...patch }));
  return { value, set, dirty, save };
}

function SaveRow({ dirty, pending, label }: { dirty: boolean; pending: boolean; label: string }) {
  const common = useTranslations('common');
  return (
    <div className="flex items-center gap-3">
      <Button type="submit" loading={pending} disabled={!dirty}>
        {label}
      </Button>
      <span role="status" className="text-caption text-text-muted">
        {dirty ? common('unsaved') : null}
      </span>
    </div>
  );
}

export function WeddingSettings({
  weddingId,
  settings,
  canWrite,
  movingEvents,
}: {
  weddingId: string;
  settings: WeddingSettingsDto;
  canWrite: boolean;
  /** Names of the events held on the wedding day: they move with it. */
  movingEvents: readonly string[];
}) {
  const t = useTranslations('settings.wedding');
  const locale = useLocale() as Locale;
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();

  const details = useSection(
    weddingId,
    'details',
    {
      partner1Name: settings.partner1Name,
      partner2Name: settings.partner2Name,
      city: settings.city,
      currency: settings.currency as Currency,
    },
    (v) => ({ ...v, city: v.city.trim() }),
  );
  const languages = useSection(
    weddingId,
    'languages',
    { locales: settings.locales, defaultLocale: settings.defaultLocale },
    (v) => v,
  );
  const deadline = useSection(
    weddingId,
    'deadline',
    { rsvpDeadline: settings.rsvpDeadline ?? '' },
    (v) => ({
      rsvpDeadline: v.rsvpDeadline || null,
    }),
  );

  const client = useQueryClient();
  const [moving, setMoving] = useState(false);
  const [date, setDate] = useState(settings.date);
  const [timezone, setTimezone] = useState(settings.timezone);
  const move = useMutation({
    meta: { silent: true },
    mutationFn: () => {
      const body: RescheduleWeddingInput = { date, timezone };
      return api(`/weddings/${weddingId}/date`, { method: 'PATCH', body });
    },
    onSuccess: () => {
      void refreshEvents(client, weddingId);
      setMoving(false);
      toast({ message: t('moved', { date: longDate(date, locale) }) });
      // The page is keyed by the date, so every field starts from the new one.
      router.refresh();
    },
  });

  const submit = (action: () => void) => (event: FormEvent) => {
    event.preventDefault();
    action();
  };
  const detailsValid =
    details.value.partner1Name.trim() &&
    details.value.partner2Name.trim() &&
    details.value.city.trim();

  return (
    <div>
      {canWrite ? null : <Notice className="mb-6">{t('readOnly')}</Notice>}

      <Block title={t('couple')}>
        <form
          onSubmit={submit(() => detailsValid && details.save.mutate(details.value))}
          method="post"
          className="grid w-full justify-items-start gap-4"
        >
          {details.save.error ? <InlineError>{errorText(details.save.error)}</InlineError> : null}
          <fieldset disabled={!canWrite} className="grid w-full min-w-0 gap-4">
            <div className="grid gap-3 min-[520px]:grid-cols-2">
              {(['partner1Name', 'partner2Name'] as const).map((key, index) => (
                <Field
                  key={key}
                  label={t(index === 0 ? 'first' : 'second')}
                  error={details.value[key].trim() ? null : t('nameMissing')}
                >
                  <Input
                    value={details.value[key]}
                    onChange={(e) => details.set({ [key]: e.target.value })}
                    maxLength={80}
                  />
                </Field>
              ))}
            </div>
            <Field label={t('city')} error={details.value.city.trim() ? null : t('cityMissing')}>
              <Input
                value={details.value.city}
                onChange={(e) => details.set({ city: e.target.value })}
                maxLength={80}
                autoComplete="off"
              />
            </Field>
            {details.dirty ? (
              <CitySuggestions
                value={details.value.city}
                onPick={(city) => details.set({ city })}
              />
            ) : null}
            {canWrite ? (
              <ZoneFields
                timezone={settings.timezone}
                currency={details.value.currency}
                currencyOnly
                onCurrency={(currency) => details.set({ currency })}
              />
            ) : null}
          </fieldset>
          {canWrite ? (
            <SaveRow dirty={details.dirty} pending={details.save.isPending} label={t('save')} />
          ) : null}
        </form>
      </Block>

      <Block title={t('dateTitle')}>
        <div>
          <p className="text-body-touch font-medium tabular-nums">
            {longDateWithWeekday(settings.date, locale)}
          </p>
          <p className="text-small text-text-muted">
            {t('zone', { timezone: settings.timezone.replace(/_/g, ' ') })}
          </p>
        </div>
        <Button
          icon={CalendarDays}
          onClick={() => {
            setDate(settings.date);
            setTimezone(settings.timezone);
            move.reset();
            setMoving(true);
          }}
        >
          {t('move')}
        </Button>
      </Block>

      <Block id="deadline" title={t('deadlineTitle')}>
        <form
          onSubmit={submit(() => deadline.save.mutate(deadline.value))}
          method="post"
          className="grid w-full justify-items-start gap-3"
        >
          {deadline.save.error ? <InlineError>{errorText(deadline.save.error)}</InlineError> : null}
          <Field
            label={t('deadline')}
            hint={deadline.value.rsvpDeadline ? t('deadlineHint') : t('noDeadlineHint')}
            optional
            className="w-full max-w-72"
          >
            <DateField
              value={deadline.value.rsvpDeadline}
              max={settings.date}
              disabled={!canWrite}
              onChange={(e) => deadline.set({ rsvpDeadline: e.target.value })}
            />
          </Field>
          {canWrite ? (
            <div className="flex flex-wrap items-center gap-2">
              <SaveRow dirty={deadline.dirty} pending={deadline.save.isPending} label={t('save')} />
              {deadline.value.rsvpDeadline ? (
                <Button variant="quiet" onClick={() => deadline.set({ rsvpDeadline: '' })}>
                  {t('removeDeadline')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </form>
      </Block>

      <Block title={t('languages')}>
        <form
          onSubmit={submit(() => languages.save.mutate(languages.value))}
          method="post"
          className="grid w-full justify-items-start gap-3"
        >
          {languages.save.error ? (
            <InlineError>{errorText(languages.save.error)}</InlineError>
          ) : null}
          <fieldset disabled={!canWrite}>
            <legend className="mb-1 text-small text-text-secondary">{t('languagesHint')}</legend>
            {LOCALES.map((value) => (
              <Checkbox
                key={value}
                label={<span lang={value}>{LOCALE_NAMES[value].name}</span>}
                checked={languages.value.locales.includes(value)}
                // At least one language has to stay.
                disabled={
                  !canWrite ||
                  (languages.value.locales.length === 1 && languages.value.locales[0] === value)
                }
                onChange={(e) => {
                  const locales = LOCALES.filter((l) =>
                    l === value ? e.target.checked : languages.value.locales.includes(l),
                  );
                  languages.set({
                    locales,
                    defaultLocale: locales.includes(languages.value.defaultLocale)
                      ? languages.value.defaultLocale
                      : locales[0]!,
                  });
                }}
              />
            ))}
          </fieldset>
          {languages.value.locales.length > 1 && canWrite ? (
            <RadioGroup<Locale>
              legend={t('mainLanguage')}
              value={languages.value.defaultLocale}
              onValueChange={(defaultLocale) => languages.set({ defaultLocale })}
              options={languages.value.locales.map((value) => ({
                value,
                label: LOCALE_NAMES[value].name,
              }))}
            />
          ) : null}
          {canWrite ? (
            <SaveRow dirty={languages.dirty} pending={languages.save.isPending} label={t('save')} />
          ) : null}
        </form>
      </Block>

      <Dialog
        open={moving}
        onOpenChange={(next) => !move.isPending && setMoving(next)}
        title={t('moveTitle')}
        footer={
          <Button
            variant="primary"
            loading={move.isPending}
            disabled={!date || (date === settings.date && timezone === settings.timezone)}
            onClick={() => move.mutate()}
          >
            {t('moveConfirm')}
          </Button>
        }
      >
        <div className="grid gap-4">
          {move.error ? <InlineError>{errorText(move.error)}</InlineError> : null}
          <Field label={t('newDate')} hint={date ? longDateWithWeekday(date, locale) : null}>
            <DateField value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={t('timezone')}>
            <Select
              value={timezone}
              onValueChange={setTimezone}
              options={timezoneOptions(timezone)}
            />
          </Field>
          <ul className="grid list-disc gap-1 pl-5 text-small text-text-secondary">
            <li>
              {movingEvents.length > 0
                ? t('moves.events', { events: movingEvents.join(', ') })
                : t('moves.noEvents')}
            </li>
            <li>{t('moves.others')}</li>
            {settings.rsvpDeadline ? (
              <li>{t('moves.deadline', { date: longDate(settings.rsvpDeadline, locale) })}</li>
            ) : null}
            <li>{t('moves.links')}</li>
          </ul>
        </div>
      </Dialog>
    </div>
  );
}
