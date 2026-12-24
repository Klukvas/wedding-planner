'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type {
  HouseholdDto,
  MergeHouseholdsInput,
  MergePreviewDto,
  SplitHouseholdInput,
  SplitResultDto,
} from '@wp/core/contracts/guests';
import { ArrowLeftRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input, PhoneInput, SearchInput } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { LOCALE_NAMES } from '@/lib/locales';
import { useErrorText } from '@/lib/query/use-error-text';
import { guestName, languageChoices } from './model';
import { useRefreshGuests, weddingPath } from './queries';
import { useEventLabel } from './toolbar';

/** What the split will do, said before it is done. */
export function SplitDialog({
  weddingId,
  household,
  locales,
  onClose,
  onDone,
}: {
  weddingId: string;
  household: HouseholdDto;
  locales: readonly Locale[];
  onClose: () => void;
  onDone: (result: SplitResultDto) => void;
}) {
  const t = useTranslations('guests.split');
  const form = useTranslations('guests.form');
  const common = useTranslations('common');
  const errorText = useErrorText();
  const toast = useToast();
  const refresh = useRefreshGuests(weddingId);
  const [moving, setMoving] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [locale, setLocale] = useState<Locale | 'same'>('same');

  const movers = household.guests.filter((g) => moving.includes(g.id));
  const stayers = household.guests.filter((g) => !moving.includes(g.id));
  const valid = movers.length > 0 && stayers.length > 0;
  const list = (guests: HouseholdDto['guests']) => guests.map((g) => guestName(g)).join(', ');

  const split = useMutation({
    meta: { silent: true },
    mutationFn: () => {
      const body: SplitHouseholdInput = {
        version: household.version,
        guestIds: moving,
        name: name.trim() || undefined,
        phone: phone.trim() || null,
        email: email.trim() || null,
        preferredLocale: locale === 'same' ? undefined : locale,
      };
      return api<SplitResultDto>(`${weddingPath(weddingId)}/households/${household.id}/split`, {
        method: 'POST',
        body,
      });
    },
    onSuccess: async (result) => {
      await refresh();
      toast({ message: t('done', { name: result.created.name }) });
      onDone(result);
    },
    onError: () => void refresh(),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid && !split.isPending) split.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('title', { name: household.name })}
      description={t('intro')}
      footer={
        <>
          <Button onClick={onClose}>{common('cancel')}</Button>
          <Button
            type="submit"
            form="split-form"
            variant="primary"
            disabled={!valid}
            loading={split.isPending}
          >
            {t('confirm')}
          </Button>
        </>
      }
    >
      <form id="split-form" onSubmit={submit} method="post" noValidate className="grid gap-4">
        {split.error ? <InlineError>{errorText(split.error)}</InlineError> : null}
        <fieldset>
          <legend className="font-medium">{t('who')}</legend>
          {household.guests.map((guest) => (
            <Checkbox
              key={guest.id}
              label={guestName(guest)}
              checked={moving.includes(guest.id)}
              onChange={(event) =>
                setMoving((ids) =>
                  event.target.checked ? [...ids, guest.id] : ids.filter((id) => id !== guest.id),
                )
              }
            />
          ))}
          {movers.length > 0 && stayers.length === 0 ? (
            <p role="alert" className="text-caption text-danger">
              {t('keepOne')}
            </p>
          ) : null}
        </fieldset>
        {movers.length > 0 ? (
          <>
            <Field label={t('newName')} hint={form('nameHint')}>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </Field>
            <Field label={form('phone')} optional>
              <PhoneInput value={phone} onChange={(e) => setPhone(e.target.value)} />
            </Field>
            <Field label={form('email')} optional>
              <Input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="off"
                maxLength={254}
              />
            </Field>
            <Field label={form('language')}>
              <Select
                value={locale}
                onValueChange={(value) => setLocale(value as Locale | 'same')}
                options={[
                  { value: 'same', label: t('sameLanguage') },
                  ...languageChoices(locales).map((value) => ({
                    value,
                    label: LOCALE_NAMES[value].name,
                  })),
                ]}
              />
            </Field>
          </>
        ) : null}
        {valid ? (
          <div className="border-t border-line pt-3" role="status">
            <h3 className="font-medium">{t('preview')}</h3>
            <dl className="mt-1 grid gap-2 text-small">
              <div>
                <dt className="text-text-muted">{t('staying', { name: household.name })}</dt>
                <dd className="wrap-anywhere">{list(stayers)}</dd>
              </div>
              <div>
                <dt className="text-text-muted">{t('leaving')}</dt>
                <dd className="wrap-anywhere">{list(movers)}</dd>
              </div>
            </dl>
            <ul className="mt-3 grid list-disc gap-1 pl-4 text-small text-text-secondary">
              <li>{t('answers')}</li>
              <li>{t(household.linkStatus === 'active' ? 'linkBoth' : 'linkNone')}</li>
              <li>{t('seats')}</li>
            </ul>
          </div>
        ) : null}
      </form>
    </Dialog>
  );
}

const RESULT_LIST = 8;

/** Pick the other household, read what will happen, then merge. */
export function MergeDialog({
  weddingId,
  first,
  second,
  households,
  events,
  onClose,
  onDone,
}: {
  weddingId: string;
  /** The household that stays unless the person swaps them. */
  first: HouseholdDto;
  /** Already chosen when two were ticked in the list. */
  second?: HouseholdDto;
  households: readonly HouseholdDto[];
  events: readonly EventDto[];
  onClose: () => void;
  onDone: (household: HouseholdDto) => void;
}) {
  const t = useTranslations('guests.merge');
  const common = useTranslations('common');
  const errorText = useErrorText();
  const toast = useToast();
  const label = useEventLabel();
  const refresh = useRefreshGuests(weddingId);
  const [pair, setPair] = useState<[HouseholdDto, HouseholdDto | undefined]>([first, second]);
  const [search, setSearch] = useState('');
  const [target, source] = pair;

  const base = `${weddingPath(weddingId)}/households/${target.id}/merge`;
  const preview = useQuery({
    queryKey: ['merge-preview', target.id, source?.id],
    queryFn: ({ signal }) =>
      api<MergePreviewDto>(`${base}/preview`, {
        method: 'POST',
        body: { sourceId: source!.id },
        signal,
      }),
    enabled: Boolean(source),
    // It carries the versions the merge is checked against.
    staleTime: 0,
    gcTime: 0,
  });
  const plan = preview.data;

  const merge = useMutation({
    meta: { silent: true },
    mutationFn: () => {
      const body: MergeHouseholdsInput = {
        sourceId: source!.id,
        version: plan!.version,
        sourceVersion: plan!.sourceVersion,
      };
      return api<HouseholdDto>(base, { method: 'POST', body });
    },
    onSuccess: async (household) => {
      await refresh();
      toast({ message: t('done', { name: household.name }) });
      onDone(household);
    },
    onError: () => {
      void refresh();
      void preview.refetch();
    },
  });

  const needle = search.trim().toLocaleLowerCase();
  const choices = households.filter(
    (h) =>
      h.id !== target.id &&
      (!needle ||
        [h.name, ...h.guests.map(guestName)].some((v) => v.toLocaleLowerCase().includes(needle))),
  );
  const nameOf = (guestId: string) => {
    const guest = [target, source].flatMap((h) => h?.guests ?? []).find((g) => g.id === guestId);
    return guest ? guestName(guest) : '';
  };
  const eventOf = (id: string) => {
    const event = events.find((e) => e.id === id);
    return event ? label(event) : '';
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('title')}
      description={source ? undefined : t('choose', { name: target.name })}
      footer={
        <>
          <Button onClick={onClose}>{common('cancel')}</Button>
          {source ? (
            <Button
              variant="primary"
              disabled={!plan?.allowed}
              loading={merge.isPending}
              onClick={() => !merge.isPending && merge.mutate()}
            >
              {t('confirm')}
            </Button>
          ) : null}
        </>
      }
    >
      {!source ? (
        <div className="grid gap-3">
          <SearchInput value={search} onValueChange={setSearch} aria-label={t('search')} />
          <ul className="border-t border-line">
            {choices.slice(0, RESULT_LIST).map((h) => (
              <li key={h.id} className="border-b border-line">
                <button
                  type="button"
                  onClick={() => setPair([target, h])}
                  className="block min-h-11 w-full py-2 text-left -outline-offset-2 hover:bg-surface-sunken"
                >
                  <span className="block font-medium wrap-anywhere">{h.name}</span>
                  <span className="block text-caption text-text-muted wrap-anywhere">
                    {h.guests.map(guestName).join(', ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {choices.length > RESULT_LIST ? (
            <p className="text-caption text-text-muted">{t('narrow')}</p>
          ) : null}
          {choices.length === 0 ? <p className="text-text-muted">{t('nobody')}</p> : null}
        </div>
      ) : (
        <div className="grid gap-4">
          {merge.error ? <InlineError>{errorText(merge.error)}</InlineError> : null}
          <div className="grid gap-1">
            <p className="text-small text-text-muted">{t('stays')}</p>
            <p className="font-medium wrap-anywhere">{target.name}</p>
            <p className="mt-2 text-small text-text-muted">{t('joins')}</p>
            <p className="font-medium wrap-anywhere">{source.name}</p>
            <Button
              size="sm"
              variant="quiet"
              icon={ArrowLeftRight}
              className="-ml-3 justify-self-start"
              onClick={() => setPair([source, target])}
            >
              {t('swap')}
            </Button>
          </div>
          {preview.isPending ? <Skeleton className="h-32 w-full" /> : null}
          {preview.error ? <InlineError>{errorText(preview.error)}</InlineError> : null}
          {plan ? (
            <div className="grid gap-3 border-t border-line pt-3" role="status">
              <h3 className="font-medium">{t('preview')}</h3>
              <p className="text-small wrap-anywhere">
                {t('result', { name: plan.result.name, count: plan.result.guests })}
              </p>
              <ul className="grid list-disc gap-1 pl-4 text-small text-text-secondary">
                <li>{t('answers')}</li>
                <li>{t('links')}</li>
                {plan.addedInvites.map((added) => (
                  <li key={added.guestId}>
                    {t('invited', {
                      name: nameOf(added.guestId),
                      events: added.eventIds.map(eventOf).join(', '),
                    })}
                  </li>
                ))}
                {plan.rules.some((r) => r.outcome === 'rewritten') ? (
                  <li>{t('rulesRewritten')}</li>
                ) : null}
                {plan.rules.some((r) => r.outcome === 'removed') ? (
                  <li>{t('rulesRemoved')}</li>
                ) : null}
              </ul>
              {plan.conflicts.length > 0 ? (
                <Notice tone="warn">
                  <ul className="grid gap-1">
                    {plan.conflicts.map((conflict) => (
                      <li key={conflict.code} className="wrap-anywhere">
                        {t(`conflict.${conflict.code}`, {
                          kept: conflict.kept ?? '',
                          dropped: conflict.dropped ?? '',
                        })}
                      </li>
                    ))}
                  </ul>
                </Notice>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
