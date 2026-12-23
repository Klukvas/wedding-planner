'use client';

import type { Locale } from '@wp/config/locales';
import type { SendRowDto } from '@wp/core/contracts/delivery';
import { Send } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { when } from '@/components/wedding/when';
import { cx } from '@/components/ui/cx';
import { IconButton } from '@/components/ui/icon-button';
import { stageOf, type Stage } from './model';

const DOT: Record<Stage, string> = {
  none: 'border-control bg-surface',
  sent: 'border-accent bg-surface',
  opened: 'border-accent bg-accent-soft',
  answered: 'border-accent bg-accent',
  revoked: 'border-danger bg-surface',
};

export function InviteList({
  rows,
  timezone,
  selectedId,
  checked,
  canWrite,
  onCheck,
  onOpen,
  onQuick,
}: {
  rows: readonly SendRowDto[];
  timezone: string;
  selectedId: string | null;
  checked: ReadonlySet<string>;
  canWrite: boolean;
  onCheck: (householdId: string, on: boolean) => void;
  onOpen: (householdId: string) => void;
  onQuick: (row: SendRowDto) => void;
}) {
  const t = useTranslations('send');
  const channel = useTranslations('guests.channel');
  const locale = useLocale() as Locale;
  const status = (row: SendRowDto) => {
    const stage = stageOf(row);
    const at =
      stage === 'answered'
        ? row.respondedAt
        : stage === 'opened'
          ? row.firstOpenedAt
          : stage === 'sent'
            ? row.sentAt
            : null;
    return [
      row.emailStatus === 'queued' ? t('stage.queued') : t(`stage.${stage}`),
      at ? when(at, locale, timezone) : null,
      stage === 'sent' && row.lastDelivery ? channel(row.lastDelivery.channel) : null,
      row.emailStatus === 'failed' ? t('stage.emailFailed') : null,
    ]
      .filter(Boolean)
      .join(' · ');
  };
  return (
    <ul className="border-t border-line-strong">
      {rows.map((row) => (
        <li
          key={row.householdId}
          className={cx(
            'flex items-center gap-1 border-b border-line [contain-intrinsic-size:auto_84px] [content-visibility:auto]',
            (selectedId === row.householdId || checked.has(row.householdId)) && 'bg-surface-sunken',
          )}
        >
          {canWrite ? (
            <label className="flex min-h-11 w-11 shrink-0 cursor-pointer items-center justify-center self-stretch">
              <input
                type="checkbox"
                className="size-4 accent-(--color-text)"
                aria-label={t('select', { name: row.name })}
                checked={checked.has(row.householdId)}
                onChange={(event) => onCheck(row.householdId, event.target.checked)}
              />
            </label>
          ) : null}
          <button
            type="button"
            aria-current={selectedId === row.householdId || undefined}
            onClick={() => onOpen(row.householdId)}
            className="min-w-0 flex-1 py-3 text-left -outline-offset-2"
          >
            <span className="block font-medium wrap-anywhere">{row.name}</span>
            <span className="block truncate text-caption text-text-muted">
              {row.guestNames.join(', ')}
            </span>
            <span className="mt-1 flex items-center gap-2 text-small text-text-secondary tabular-nums">
              <span
                aria-hidden="true"
                className={cx('size-2.5 shrink-0 rounded-full border', DOT[stageOf(row)])}
              />
              <span className="min-w-0">{status(row)}</span>
            </span>
          </button>
          {canWrite && row.linkStatus !== 'revoked' ? (
            <IconButton
              icon={Send}
              label={t('quick', { name: row.name })}
              onClick={() => onQuick(row)}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
