'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import type { InviteLinkDto } from '@wp/core/contracts/invites';
import { Ban, Check, Copy, Ellipsis, Link2, RefreshCw, Share2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, useSyncExternalStore } from 'react';
import { when } from '@/components/wedding/when';
import { Button } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { ConfirmDialog } from '@/components/ui/dialog';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/inline-error';
import { Menu, MenuItem, MenuLabel } from '@/components/ui/menu';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { focusWhenClear } from './focus';
import { MESSENGERS, messengerUrl, type Messenger } from './messengers';
import { CHANNELS, type Channel } from './model';
import { useRefreshGuests, weddingPath } from './queries';

const never = () => () => {};
/** The phone's share sheet exists only in some browsers and only on touch is it the best way. */
const useNativeShare = () =>
  useSyncExternalStore(
    never,
    () => 'share' in navigator && window.matchMedia('(pointer: coarse)').matches,
    () => false,
  );

export function HouseholdLink({
  weddingId,
  household,
  timezone,
  guestLocale,
  canWrite,
}: {
  weddingId: string;
  household: HouseholdDto;
  timezone: string;
  /** The language the household reads: the message around the link is written in it. */
  guestLocale: Locale;
  canWrite: boolean;
}) {
  const t = useTranslations('guests.link');
  const channelName = useTranslations('guests.channel');
  const locale = useLocale() as Locale;
  const toast = useToast();
  const client = useQueryClient();
  const refresh = useRefreshGuests(weddingId);
  const share = useNativeShare();
  const [confirm, setConfirm] = useState<'reissue' | 'revoke' | null>(null);
  const [copied, setCopied] = useState(false);

  const base = `${weddingPath(weddingId)}/households/${household.id}`;
  const key = ['invite-link', household.id];
  const link = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api<InviteLinkDto>(`${base}/invite-link`, { signal }),
  });
  const data = link.data;

  const store = (next: InviteLinkDto) => {
    client.setQueryData(key, next);
    void refresh();
  };
  const issue = useMutation({
    mutationFn: () => api<InviteLinkDto>(`${base}/invite-link`, { method: 'POST' }),
    onSuccess: store,
  });
  const reissue = useMutation({
    mutationFn: () => api<InviteLinkDto>(`${base}/invite-link/reissue`, { method: 'POST' }),
    onSuccess: (next) => {
      store(next);
      toast({ message: t('reissued') });
    },
  });
  const revoke = useMutation({
    mutationFn: () => api<InviteLinkDto>(`${base}/invite-link`, { method: 'DELETE' }),
    onSuccess: (next) => {
      store(next);
      toast({ message: t('revoked') });
      // The menu that asked goes with the link.
      focusWhenClear(() => document.querySelector('[data-link-create]'), {
        onlyIfLost: true,
        behind: 1,
      });
    },
  });
  const mark = useMutation({
    mutationFn: (channel: Channel) =>
      api<InviteLinkDto>(`${base}/deliveries`, { method: 'POST', body: { channel } }),
    onSuccess: (next) => {
      store(next);
      toast({ id: 'sent', message: t('marked') });
    },
  });

  // Offer the note "sent" right where the link was just taken from.
  const offerMark = (message: string, channel: Channel) =>
    toast({
      id: 'sent',
      message,
      action: data?.sentAt
        ? undefined
        : { label: t('markSent'), onClick: () => mark.mutate(channel) },
    });

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      offerMark(t('copied'), 'copy');
    } catch {
      toast({ tone: 'error', message: t('copyFailed') });
    }
  };
  const openShare = async (url: string) => {
    try {
      await navigator.share({ text: t(`message.${guestLocale}`), url });
      offerMark(t('shared'), 'share');
    } catch {
      // Closing the share sheet is not a failure.
    }
  };

  const send = (messenger: Messenger, url: string) => {
    const message = t(`message.${guestLocale}`);
    const target = messengerUrl(messenger, message, url, household.phoneE164);
    if (messenger !== 'viber') {
      window.open(target, '_blank', 'noopener,noreferrer');
      offerMark(t('opening', { app: channelName(messenger) }), messenger);
      return;
    }
    // Viber has no web page: if the window is still here a moment later, the app did not open.
    let left = false;
    const leave = () => (left = true);
    window.addEventListener('blur', leave, { once: true });
    window.location.assign(target);
    setTimeout(() => {
      window.removeEventListener('blur', leave);
      if (left || document.visibilityState === 'hidden') {
        offerMark(t('opening', { app: channelName(messenger) }), messenger);
        return;
      }
      toast({
        id: 'sent',
        message: t('viberMissing'),
        action: {
          label: t('copyText'),
          onClick: () => void navigator.clipboard.writeText(`${message}\n${url}`),
        },
      });
    }, 1500);
  };

  if (link.isPending) return <Skeleton className="h-40 w-full" />;
  if (!data) {
    return (
      <Notice
        tone="warn"
        action={
          <Button size="xs" onClick={() => void link.refetch()}>
            {t('retry')}
          </Button>
        }
      >
        {t('loadFailed')}
      </Notice>
    );
  }

  const steps = [
    {
      key: 'created',
      done: data.status !== 'none',
      at: null,
      note: null,
    },
    {
      key: 'sent',
      done: Boolean(data.sentAt),
      at: data.sentAt,
      note: data.lastChannel
        ? channelName(data.lastChannel === 'email' ? 'email' : data.lastChannel)
        : null,
    },
    { key: 'opened', done: Boolean(data.firstOpenedAt), at: data.firstOpenedAt, note: null },
    { key: 'replied', done: Boolean(data.respondedAt), at: data.respondedAt, note: null },
  ] as const;

  return (
    <section aria-label={t('title')}>
      {data.status === 'revoked' ? (
        <Notice tone="warn" className="mb-3">
          {t('revokedNotice')}
        </Notice>
      ) : null}
      {canWrite ? (
        <div className="flex flex-wrap items-center gap-2">
          {data.url ? (
            <>
              {share ? (
                <Button
                  variant="primary"
                  icon={Share2}
                  className="max-md:flex-1"
                  onClick={() => void openShare(data.url!)}
                >
                  {t('share')}
                </Button>
              ) : null}
              <Button
                variant={share ? 'secondary' : 'primary'}
                icon={copied ? Check : Copy}
                className="max-md:flex-1"
                onClick={() => void copy(data.url!)}
              >
                {t('copy')}
              </Button>
              <Menu
                trigger={
                  <Button loading={mark.isPending} className="max-md:flex-1">
                    {t('markSent')}
                  </Button>
                }
              >
                <MenuLabel>{t('markHow')}</MenuLabel>
                {CHANNELS.map((channel) => (
                  <MenuItem key={channel} onSelect={() => mark.mutate(channel)}>
                    {channelName(channel)}
                  </MenuItem>
                ))}
              </Menu>
            </>
          ) : (
            <Button
              data-link-create
              variant="primary"
              icon={Link2}
              loading={issue.isPending}
              onClick={() => issue.mutate()}
            >
              {t(data.status === 'revoked' ? 'createNew' : 'create')}
            </Button>
          )}
        </div>
      ) : null}
      {data.url && canWrite ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-caption text-text-muted">{t('sendVia')}</span>
          {MESSENGERS.map((messenger) => (
            <Button key={messenger} size="sm" onClick={() => send(messenger, data.url!)}>
              {channelName(messenger)}
            </Button>
          ))}
        </div>
      ) : null}
      {data.url ? (
        <div className="mt-3 flex items-center gap-1">
          <p className="min-w-0 flex-1 truncate rounded-m bg-surface-sunken px-3 py-2 text-small text-text-secondary">
            {data.url.replace(/^https?:\/\//, '')}
          </p>
          {canWrite ? (
            <Menu align="end" trigger={<IconButton icon={Ellipsis} label={t('more')} />}>
              <MenuItem icon={RefreshCw} onSelect={() => setConfirm('reissue')}>
                {t('reissue')}
              </MenuItem>
              <MenuItem icon={Ban} tone="danger" onSelect={() => setConfirm('revoke')}>
                {t('revoke')}
              </MenuItem>
            </Menu>
          ) : null}
        </div>
      ) : null}

      <ol className="mt-4 grid">
        {steps.map((step, index) => (
          <li key={step.key} className="relative flex gap-3 pb-3 last:pb-0">
            {index < steps.length - 1 ? (
              <span
                aria-hidden="true"
                className={cx(
                  'absolute top-4 bottom-0 left-[5px] w-px',
                  steps[index + 1]!.done ? 'bg-accent' : 'bg-line-strong',
                )}
              />
            ) : null}
            <span
              aria-hidden="true"
              className={cx(
                'mt-1 size-[11px] shrink-0 rounded-full border',
                step.done ? 'border-accent bg-accent' : 'border-control bg-surface',
              )}
            />
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
              <span className={cx(!step.done && 'text-text-muted')}>
                {t(`steps.${step.key}.${step.done ? 'done' : 'todo'}`)}
                {step.note && step.done ? (
                  <span className="text-text-muted"> · {step.note}</span>
                ) : null}
              </span>
              {step.at ? (
                <span className="text-caption text-text-muted tabular-nums">
                  {when(step.at, locale, timezone)}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ol>

      <ConfirmDialog
        open={confirm === 'reissue'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t('reissueTitle')}
        description={t('reissueBody')}
        confirmLabel={t('reissue')}
        tone="primary"
        onConfirm={() => reissue.mutateAsync()}
      />
      <ConfirmDialog
        open={confirm === 'revoke'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t('revokeTitle')}
        description={t('revokeBody')}
        confirmLabel={t('revoke')}
        onConfirm={() => revoke.mutateAsync()}
      />
    </section>
  );
}
