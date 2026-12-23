'use client';

import type { Locale } from '@wp/config/locales';
import type { ReminderBoardDto } from '@wp/core/contracts/reminders';
import { Check, Mail, Send } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { dayMonth, when } from '@/components/wedding/when';
import { Button, ButtonLink } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { LOCALE_NAMES } from '@/lib/locales';
import { ChannelButtons, MessagePreview } from './channel-buttons';
import type { ReminderRow } from './model';
import { PendingPrompt } from './pending-prompt';
import type { Channels } from './use-channels';

/** The reply date and the days on which reminders go out by themselves. */
export function Schedule({
  reminders,
  settingsHref,
}: {
  reminders: ReminderBoardDto;
  settingsHref: string;
}) {
  const t = useTranslations('send.schedule');
  const locale = useLocale() as Locale;
  if (!reminders.deadline) {
    return (
      <p className="mb-5 text-text-secondary">
        {t('none')}{' '}
        <Link href={settingsHref} className="underline decoration-line-strong underline-offset-4">
          {t('set')}
        </Link>
      </p>
    );
  }
  return (
    <div className="mb-5 flex flex-wrap items-baseline gap-x-5 gap-y-1 border-y border-line py-3">
      <p className="font-medium">{t('deadline', { date: dayMonth(reminders.deadline, locale) })}</p>
      {reminders.schedule.length > 0 ? (
        <ul aria-label={t('label')} className="flex flex-wrap gap-x-4 gap-y-1 text-small">
          {reminders.schedule.map((step) => (
            <li
              key={step.daysBefore}
              className={cx(
                'inline-flex items-center gap-1 tabular-nums',
                step.reached ? 'text-text-muted' : 'text-text-secondary',
              )}
            >
              {step.reached ? <Check size={14} aria-hidden="true" /> : null}
              {t('step', { date: dayMonth(step.date, locale), days: step.daysBefore })}
              {step.reached ? <span className="sr-only">{t('passed')}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function RemindList({
  reminders,
  rows,
  timezone,
  selectedId,
  canWrite,
  onOpen,
  onQuick,
  onEmailAll,
  sendHref,
}: {
  reminders: ReminderBoardDto;
  rows: readonly ReminderRow[];
  timezone: string;
  selectedId: string | null;
  canWrite: boolean;
  onOpen: (householdId: string) => void;
  onQuick: (row: ReminderRow) => void;
  onEmailAll: (householdIds: string[]) => void;
  sendHref: string;
}) {
  const t = useTranslations('send.remind');
  const locale = useLocale() as Locale;
  const byEmail = reminders.households.filter((r) => r.reason === 'not_emailed');

  if (reminders.households.length === 0) {
    return (
      <EmptyState
        level={2}
        title={reminders.unanswered === 0 ? t('nobodyTitle') : t('allRemindedTitle')}
        description={
          reminders.unanswered === 0 ? t('nobody') : t('allReminded', { count: reminders.emailed })
        }
        action={<ButtonLink href={sendHref}>{t('toList')}</ButtonLink>}
      />
    );
  }
  return (
    <>
      <p className="mb-3 text-text-secondary">
        {t('summary', { count: reminders.unanswered, emailed: reminders.emailed })}
      </p>
      {canWrite && byEmail.length > 0 ? (
        <Button
          icon={Mail}
          className="mb-3 max-md:w-full"
          onClick={() => onEmailAll(byEmail.map((r) => r.householdId))}
        >
          {t('emailAll', { count: byEmail.length })}
        </Button>
      ) : null}
      <ul className="border-t border-line-strong">
        {rows.map((row) => (
          <li
            key={row.householdId}
            className={cx(
              'flex items-center gap-2 border-b border-line',
              selectedId === row.householdId && 'bg-surface-sunken',
            )}
          >
            <button
              type="button"
              onClick={() => onOpen(row.householdId)}
              className="min-w-0 flex-1 py-3 text-left -outline-offset-2 md:px-2"
            >
              <span className="block font-medium wrap-anywhere">{row.name}</span>
              <span className="block text-caption text-text-muted wrap-anywhere">
                {[row.guestNames.join(', '), LOCALE_NAMES[row.locale].name].join(' · ')}
              </span>
              <span className="mt-1 block text-small text-text-secondary">
                {row.remindedAt
                  ? t('reminded', { date: when(row.remindedAt, locale, timezone) })
                  : t(`reason.${row.reason}`)}
              </span>
            </button>
            {canWrite && row.links ? (
              <IconButton
                icon={Send}
                label={t('quick', { name: row.name })}
                onClick={() => onQuick(row)}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}

export function RemindCard({
  row,
  canWrite,
  channels,
  onEmail,
  emailing,
}: {
  row: ReminderRow;
  canWrite: boolean;
  channels: Channels;
  onEmail: (householdIds: string[]) => void;
  emailing: boolean;
}) {
  const t = useTranslations('send');
  const names = useTranslations('guests.channel');
  return (
    <div className="grid gap-4">
      <p className="text-small text-text-muted wrap-anywhere">
        {[row.guestNames.join(', '), LOCALE_NAMES[row.locale].name].join(' · ')}
      </p>
      <p className="text-small text-text-secondary">{t(`remind.reason.${row.reason}`)}</p>
      {channels.pending?.householdId === row.householdId ? (
        <PendingPrompt channels={channels} />
      ) : null}
      {row.links && canWrite ? (
        <>
          <MessagePreview target={row} lang={row.locale} />
          <ChannelButtons target={row} purpose="reminder" channels={channels}>
            {row.reason === 'not_emailed' || row.reason === 'email_failed' ? (
              <Button icon={Mail} loading={emailing} onClick={() => onEmail([row.householdId])}>
                {names('email')}
              </Button>
            ) : null}
          </ChannelButtons>
        </>
      ) : (
        <p className="text-text-muted">{t('readOnly')}</p>
      )}
    </div>
  );
}
