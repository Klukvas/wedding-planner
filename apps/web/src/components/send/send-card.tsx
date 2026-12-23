'use client';

import { useMutation } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { SendRowDto } from '@wp/core/contracts/delivery';
import type { InviteLinkDto } from '@wp/core/contracts/invites';
import { Link2, Mail } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { when } from '@/components/wedding/when';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/inline-error';
import { api } from '@/lib/api/client';
import { LOCALE_NAMES } from '@/lib/locales';
import { ChannelButtons, MessagePreview } from './channel-buttons';
import { canEmail, type Target } from './model';
import { PendingPrompt } from './pending-prompt';
import type { Channels } from './use-channels';

/** One family: what they get and every way of sending it. */
export function SendCard({
  weddingId,
  row,
  target,
  timezone,
  canWrite,
  channels,
  prompting,
  onEmail,
  emailing,
  onEditText,
}: {
  weddingId: string;
  row: SendRowDto;
  /** The row with the couple's own message applied. */
  target: Target;
  timezone: string;
  canWrite: boolean;
  channels: Channels;
  /** False while another surface is asking the "sent?" question. */
  prompting: boolean;
  onEmail: (householdId: string) => void;
  emailing: boolean;
  onEditText?: () => void;
}) {
  const t = useTranslations('send');
  const names = useTranslations('guests.channel');
  const locale = useLocale() as Locale;
  const issue = useMutation({
    mutationFn: () =>
      api<InviteLinkDto>(`/weddings/${weddingId}/households/${row.householdId}/invite-link`, {
        method: 'POST',
      }),
    onSuccess: () => channels.refresh(),
  });
  const mine = prompting && channels.pending?.householdId === row.householdId;
  const last = row.lastDelivery;

  return (
    <div className="grid gap-4">
      <p className="text-small text-text-muted wrap-anywhere">
        {[row.guestNames.join(', '), LOCALE_NAMES[row.locale].name].filter(Boolean).join(' · ')}
      </p>
      {mine ? <PendingPrompt channels={channels} /> : null}
      {row.linkStatus === 'revoked' ? <Notice tone="warn">{t('revoked')}</Notice> : null}
      {row.emailStatus === 'failed' ? <Notice tone="warn">{t('emailFailed')}</Notice> : null}

      {target.links && canWrite ? (
        <>
          <MessagePreview target={target} lang={row.locale} />
          {onEditText ? (
            <Button
              size="sm"
              variant="quiet"
              className="-mt-2 -ml-3 justify-self-start"
              onClick={onEditText}
            >
              {t('editText')}
            </Button>
          ) : null}
          <ChannelButtons target={target} purpose="invitation" channels={channels}>
            {canEmail(row) ? (
              <Button icon={Mail} loading={emailing} onClick={() => onEmail(row.householdId)}>
                {names('email')}
              </Button>
            ) : null}
          </ChannelButtons>
          {canEmail(row) ? null : (
            <p className="text-caption text-text-muted">
              {t(row.emailOptedOut ? 'skip.opted_out' : 'skip.no_email')}
            </p>
          )}
        </>
      ) : canWrite && row.linkStatus !== 'active' ? (
        <Button
          variant="primary"
          size="lg"
          icon={Link2}
          loading={issue.isPending}
          onClick={() => issue.mutate()}
        >
          {t(row.linkStatus === 'revoked' ? 'newLink' : 'createLink')}
        </Button>
      ) : (
        <p className="text-text-muted">{t('readOnly')}</p>
      )}

      {last ? (
        <p className="border-t border-line pt-3 text-caption text-text-muted tabular-nums">
          {t(`last.${last.status}`, {
            channel: names(last.channel),
            date: when(last.createdAt, locale, timezone),
          })}
        </p>
      ) : null}
    </div>
  );
}
