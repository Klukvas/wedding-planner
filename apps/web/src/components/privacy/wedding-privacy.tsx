'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import type { DietaryListDto, GuestListDto } from '@wp/core/contracts/guests';
import type { WeddingPrivacyDto } from '@wp/core/contracts/privacy';
import { todayIn } from '@wp/core/time';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { guestName } from '@/components/guests/model';
import { Block } from '@/components/settings/account/block';
import { Button, TextLink } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { SearchInput } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api/client';
import { refreshAfterGuestErasure } from '@/lib/query/day-plan';
import { longDate } from '@/lib/format';
import { useErrorText } from '@/lib/query/use-error-text';
import { DeleteDialog } from './delete-dialog';
import { downloadFile } from './download';
import { ExportButton } from './export-button';

const SHOWN = 6;

export function WeddingPrivacy({
  weddingId,
  initial,
  timeZone,
  dietary,
  canDelete,
}: {
  weddingId: string;
  initial: WeddingPrivacyDto;
  timeZone: string;
  /** Whether this person may read diet notes: the consent list and a guest's export need it. */
  dietary: boolean;
  /** Deleting the wedding and erasing a guest. */
  canDelete: boolean;
}) {
  const t = useTranslations('privacy');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const toast = useToast();
  const client = useQueryClient();
  const base = `/weddings/${weddingId}/privacy`;
  const state = useQuery({
    queryKey: ['privacy', weddingId],
    queryFn: ({ signal }) => api<WeddingPrivacyDto>(base, { signal }),
    initialData: initial,
  });
  const { deletion, retention } = state.data;
  const day = (iso: string) => longDate(todayIn(timeZone, new Date(iso)), locale);
  const changed = () => {
    void client.invalidateQueries({ queryKey: ['privacy', weddingId] });
    // The banner above every page of the wedding comes from the server.
    router.refresh();
  };
  const keep = useMutation({
    mutationFn: () => api(`${base}/deletion`, { method: 'DELETE' }),
    onSuccess: () => {
      toast({ message: t('wedding.kept') });
      changed();
    },
  });

  return (
    <div className="mt-10 border-t border-line-strong pt-6">
      <Block title={t('export.title')}>
        <p className="text-text-secondary">{t('export.wedding')}</p>
        <ExportButton path={`${base}/export`} sensitive={dietary} />
      </Block>

      {dietary ? (
        <>
          <Block title={t('guest.title')}>
            <GuestData weddingId={weddingId} canErase={canDelete} />
          </Block>
          <Block title={t('consents.title')}>
            <Consents weddingId={weddingId} day={day} />
          </Block>
        </>
      ) : null}

      <Block title={t('retention.title')}>
        <p className="text-text-secondary">
          {retention.purgedAt
            ? t('retention.purged', { date: day(retention.purgedAt) })
            : retention.noticeSentAt
              ? t('retention.noticed', { date: longDate(retention.date, locale) })
              : t('retention.upcoming', {
                  date: longDate(retention.date, locale),
                  months: LIMITS.retentionMonths,
                })}
        </p>
      </Block>

      <Block title={t('wedding.title')}>
        {deletion ? (
          <>
            <Notice tone="warn" role="status">
              {t('wedding.scheduled', { date: day(deletion.executeAt) })}
            </Notice>
            {canDelete ? (
              <Button loading={keep.isPending} onClick={() => keep.mutate()}>
                {t('wedding.keep')}
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <p className="text-text-secondary">
              {t('wedding.body', { days: LIMITS.deletionGraceDays })}
            </p>
            {canDelete ? (
              <DeleteDialog
                path={`${base}/deletion`}
                trigger={t('wedding.button')}
                title={t('wedding.dialogTitle')}
                description={t('wedding.dialogBody', { days: LIMITS.deletionGraceDays })}
                confirmLabel={t('wedding.confirm')}
                onDone={changed}
              />
            ) : (
              <Notice>{t('wedding.forbidden')}</Notice>
            )}
          </>
        )}
      </Block>
    </div>
  );
}

function GuestData({ weddingId, canErase }: { weddingId: string; canErase: boolean }) {
  const t = useTranslations('privacy.guest');
  const errorText = useErrorText();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);
  const found = useQuery({
    queryKey: ['privacy', weddingId, 'guests', search],
    queryFn: ({ signal }) =>
      api<GuestListDto>(`/weddings/${weddingId}/guests?search=${encodeURIComponent(search)}`, {
        signal,
      }),
    enabled: search.length > 0,
  });
  const guests = search ? (found.data?.households.flatMap((h) => h.guests) ?? []) : [];
  const save = useMutation({
    mutationFn: (guestId: string) =>
      downloadFile(`/weddings/${weddingId}/privacy/guests/${guestId}/export`, 'guest.json'),
  });

  return (
    <>
      <p className="text-text-secondary">{t('body')}</p>
      <SearchInput
        aria-label={t('search')}
        placeholder={t('search')}
        value={typed}
        onValueChange={setTyped}
        maxLength={80}
        className="w-full"
      />
      {!search ? (
        <p className="text-caption text-text-muted">{t('hint')}</p>
      ) : found.isError ? (
        <InlineError>{errorText(found.error)}</InlineError>
      ) : found.isPending ? (
        <Skeleton className="h-11 w-full" />
      ) : guests.length === 0 ? (
        <p role="status" className="text-small text-text-muted">
          {t('none')}
        </p>
      ) : (
        <ul className="w-full border-t border-line">
          {guests.slice(0, SHOWN).map((guest) => {
            const name = guestName(guest);
            return (
              <li
                key={guest.id}
                className="flex flex-wrap items-center gap-2 border-b border-line py-2"
              >
                <span className="min-w-0 flex-1 basis-40">{name}</span>
                <Button
                  size="sm"
                  aria-label={t('exportFor', { name })}
                  loading={save.isPending && save.variables === guest.id}
                  onClick={() => save.mutate(guest.id)}
                >
                  {t('export')}
                </Button>
                {canErase ? (
                  <EraseGuestDialog weddingId={weddingId} guestId={guest.id} name={name} />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {guests.length > SHOWN ? (
        <p className="text-caption text-text-muted">
          {t('more', { count: guests.length - SHOWN })}
        </p>
      ) : null}
    </>
  );
}

function EraseGuestDialog({
  weddingId,
  guestId,
  name,
}: {
  weddingId: string;
  guestId: string;
  name: string;
}) {
  const t = useTranslations('privacy.guest');
  const errorText = useErrorText();
  const toast = useToast();
  const client = useQueryClient();
  const [count, setCount] = useState(0);
  const erase = useMutation({
    meta: { silent: true },
    mutationFn: () =>
      api(`/weddings/${weddingId}/privacy/guests/${guestId}/erase`, {
        method: 'POST',
        body: { confirm: true, confirmedDayContacts: count },
      }),
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'confirmation_required') {
        setCount((error.details as { dayContacts: number }).dayContacts);
      } else {
        toast({ tone: 'error', message: errorText(error) });
      }
    },
    onSuccess: () => {
      toast({ message: t('erased') });
    },
    onSettled: (_, error) => refreshAfterGuestErasure(client, weddingId, error),
  });

  return (
    <ConfirmDialog
      trigger={
        <Button size="sm" variant="destructive" aria-label={t('eraseFor', { name })}>
          {t('erase')}
        </Button>
      }
      onOpenChange={() => setCount(0)}
      title={t('eraseTitle', { name })}
      description={
        <>
          {t('eraseBody')}
          <span role="status" className="block font-medium">
            {count > 0 ? t('eraseContacts', { count }) : null}
          </span>
        </>
      }
      confirmLabel={t('eraseConfirm')}
      onConfirm={() => erase.mutateAsync()}
    />
  );
}

const CONSENTS_SHOWN = 5;

function Consents({ weddingId, day }: { weddingId: string; day: (iso: string) => string }) {
  const t = useTranslations('privacy.consents');
  const errorText = useErrorText();
  const [all, setAll] = useState(false);
  const list = useQuery({
    queryKey: ['privacy', weddingId, 'consents'],
    queryFn: ({ signal }) => api<DietaryListDto>(`/weddings/${weddingId}/dietary`, { signal }),
  });
  return (
    <>
      <p className="text-text-secondary">{t('body')}</p>
      {list.isError ? (
        <InlineError>{errorText(list.error)}</InlineError>
      ) : list.isPending ? (
        <Skeleton className="h-11 w-full" />
      ) : list.data.notes.length === 0 ? (
        <p className="text-small text-text-muted">{t('empty')}</p>
      ) : (
        <>
          {/* A large wedding must not push the deletion out of reach. */}
          <ul className="w-full border-y border-line">
            {(all ? list.data.notes : list.data.notes.slice(0, CONSENTS_SHOWN)).map((note) => (
              <li key={note.guestId} className="border-b border-line py-2 last:border-b-0">
                <span className="block">{note.guestName}</span>
                <span className="block text-caption text-text-muted">
                  {t(note.consentSource, { date: day(note.consentAt).replace(' ', '\u00a0') })}
                </span>
              </li>
            ))}
          </ul>
          {!all && list.data.notes.length > CONSENTS_SHOWN ? (
            <Button size="sm" onClick={() => setAll(true)}>
              {t('showAll', { count: list.data.notes.length })}
            </Button>
          ) : null}
          <p className="text-caption text-text-muted">{t('withdraw')}</p>
          <TextLink href={`/app/w/${weddingId}/guests`}>{t('open')}</TextLink>
        </>
      )}
    </>
  );
}
