'use client';

import type { Locale } from '@wp/config/locales';
import type { ExportDto, PrintKind } from '@wp/core/contracts/print';
import { Download, FileText, RotateCcw, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button, buttonClass } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { IconButton } from '@/components/ui/icon-button';
import { momentIn } from '@/lib/format';

const TONES: Record<string, BadgeTone> = {
  queued: 'neutral',
  running: 'neutral',
  done: 'ok',
  failed: 'danger',
  expired: 'neutral',
};

const FAILURES = ['nothing_to_print', 'unavailable'] as const;

export function ExportList({
  exports,
  eventNames,
  canDelete,
  locked,
  onRetry,
  onRemove,
}: {
  exports: ExportDto[];
  eventNames: ReadonlyMap<string, string>;
  canDelete: boolean;
  /** PDF is not part of the plan: nothing to create again. */
  locked: boolean;
  onRetry: (item: ExportDto) => void;
  onRemove: (item: ExportDto) => Promise<unknown>;
}) {
  const t = useTranslations('print');
  const locale = useLocale() as Locale;
  const [removing, setRemoving] = useState<ExportDto | null>(null);
  // Times are the viewer's own: these files were made while they sat here.
  const moment = (iso: string) =>
    momentIn(iso, locale, Intl.DateTimeFormat().resolvedOptions().timeZone);

  const nameOf = (item: ExportDto) =>
    [t(`kind.${item.kind as PrintKind}`), item.eventId ? eventNames.get(item.eventId) : undefined]
      .filter(Boolean)
      .join(' · ');
  const size = (bytes: number) =>
    bytes < 1024 * 1024
      ? t('sizeKb', { size: Math.max(1, Math.round(bytes / 1024)) })
      : t('sizeMb', { size: (bytes / 1024 / 1024).toFixed(1) });

  return (
    <>
      <ul className="divide-y divide-line border-y border-line">
        {exports.map((item) => {
          const name = nameOf(item);
          const state = item.expired ? 'expired' : item.status;
          const busy = state === 'queued' || state === 'running';
          const failure = FAILURES.find((code) => code === item.errorCode) ?? 'internal_error';
          return (
            <li key={item.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
              <FileText size={18} aria-hidden="true" className="mt-0.5 text-text-muted" />
              <div className="min-w-0 flex-1 basis-56">
                <p className="font-medium break-words">{name}</p>
                <p className="text-caption text-text-muted" suppressHydrationWarning>
                  {[
                    moment(item.createdAt),
                    item.locale.toUpperCase(),
                    item.sizeBytes ? size(item.sizeBytes) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-caption">
                  <Badge tone={TONES[state]}>{t(`status.${state}`)}</Badge>
                  {item.containsSensitive ? <Badge tone="warn">{t('sensitive')}</Badge> : null}
                  {state === 'done' && item.expiresAt ? (
                    <span className="text-text-muted" suppressHydrationWarning>
                      {t('expiresAt', { date: moment(item.expiresAt) })}
                    </span>
                  ) : null}
                </p>
                {busy ? (
                  <div className="mt-2 flex items-center gap-3">
                    <progress
                      max={100}
                      value={item.progress}
                      aria-label={t('progress', { name })}
                      className="h-1 w-full max-w-60 appearance-none overflow-hidden rounded-pill bg-line [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-accent motion-safe:[&::-webkit-progress-value]:transition-[width]"
                    />
                    <span className="text-caption tabular-nums">{item.progress}%</span>
                  </div>
                ) : null}
                {state === 'failed' ? (
                  <p className="mt-1 text-small text-danger">{t(`failure.${failure}`)}</p>
                ) : null}
                {state === 'expired' ? (
                  <p className="mt-1 text-small text-text-muted">{t('expiredHint')}</p>
                ) : null}
              </div>
              <div className="ml-auto flex items-center gap-1">
                {state === 'done' && item.downloadUrl ? (
                  <a
                    href={item.downloadUrl}
                    download={item.fileName ?? true}
                    className={buttonClass({ variant: 'primary', size: 'sm' })}
                    aria-label={t('downloadName', { name })}
                  >
                    <Download size={16} aria-hidden="true" />
                    {t('download')}
                  </a>
                ) : null}
                {(state === 'failed' || state === 'expired') &&
                (!locked || item.kind === 'kitchen_csv') ? (
                  <Button
                    size="sm"
                    icon={RotateCcw}
                    onClick={() => onRetry(item)}
                    aria-label={t('retryName', { name })}
                  >
                    {t('retry')}
                  </Button>
                ) : null}
                {canDelete && !busy ? (
                  <IconButton
                    icon={Trash2}
                    label={t('remove', { name })}
                    onClick={() => setRemoving(item)}
                  />
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t('removeTitle')}
        description={removing ? t('removeBody', { name: nameOf(removing) }) : ''}
        confirmLabel={t('removeConfirm')}
        onConfirm={() => onRemove(removing!)}
      />
    </>
  );
}
