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
import { useToast } from '@/components/ui/toast';
import { downloadFile } from '@/components/privacy/download';
import { useErrorText } from '@/lib/query/use-error-text';
import { momentIn } from '@/lib/format';
import { removalHint, replaced } from './replaced';

const TONES: Record<string, BadgeTone> = {
  queued: 'neutral',
  running: 'neutral',
  done: 'ok',
  failed: 'danger',
  expired: 'neutral',
};

const FAILURES = ['nothing_to_print', 'plan_too_large', 'unavailable'] as const;
const LANGUAGE_NAMES: Record<Locale, string> = { uk: 'Українська', pl: 'Polski', en: 'English' };
const WITH_PAPER = ['floor_plan', 'print_package'];
const WITH_NAMES = ['floor_plan', 'print_package', 'table_cards'];

export function ExportList({
  exports,
  eventNames,
  canDelete,
  locked,
  dietaryAllowed,
  onRetry,
  onRemove,
  onGone,
}: {
  exports: ExportDto[];
  eventNames: ReadonlyMap<string, string>;
  canDelete: boolean;
  /** PDF is not part of the plan: nothing to create again. */
  locked: boolean;
  /** A file with allergy notes can only be made again by someone who may read them. */
  dietaryAllowed: boolean;
  onRetry: (item: ExportDto, clicks: number) => void;
  onRemove: (item: ExportDto) => Promise<unknown>;
  /** A download was refused: the list is behind. */
  onGone: () => void;
}) {
  const t = useTranslations('print');
  const locale = useLocale() as Locale;
  const toast = useToast();
  const errorText = useErrorText();
  const [removing, setRemoving] = useState<ExportDto | null>(null);
  // A diet note can be withdrawn while this page lies open: ask first, so that the answer to a
  // file that is gone is this list and not a saved file of error text.
  const download = (item: ExportDto, url: string) =>
    downloadFile(url.replace(/^\/api\/v1/, ''), item.fileName ?? 'export').catch(
      (error: unknown) => {
        toast({ id: `download-${item.id}`, tone: 'error', message: errorText(error) });
        onGone();
      },
    );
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

  const options = (item: ExportDto) => [
    LANGUAGE_NAMES[item.locale],
    WITH_PAPER.includes(item.kind) ? item.paper.toUpperCase() : null,
    WITH_NAMES.includes(item.kind) ? t(item.names ? 'option.names' : 'option.noNames') : null,
    item.allergyNames ? t('option.allergyNames') : null,
  ];

  return (
    <>
      <ul className="divide-y divide-line border-y border-line">
        {exports.map((item) => {
          const name = nameOf(item);
          const gone = removalHint(item, dietaryAllowed);
          const state = item.expired || gone ? 'expired' : item.status;
          const busy = state === 'queued' || state === 'running';
          const outdated = state === 'done' && item.outdated;
          const superseded = replaced(item, exports);
          const again =
            !superseded &&
            (state === 'failed' || state === 'expired' || outdated) &&
            (!locked || item.kind === 'kitchen_csv') &&
            (!item.containsSensitive || dietaryAllowed);
          const failure = FAILURES.find((code) => code === item.errorCode) ?? 'internal_error';
          return (
            <li key={item.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
              <FileText size={18} aria-hidden="true" className="mt-0.5 text-text-muted" />
              <div className="min-w-0 flex-1 basis-56">
                <p className="font-medium break-words">{name}</p>
                <p className="text-caption text-text-muted" suppressHydrationWarning>
                  {[
                    moment(item.createdAt),
                    ...options(item),
                    item.sizeBytes ? size(item.sizeBytes) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-caption">
                  <Badge tone={outdated ? 'warn' : TONES[state]}>
                    {outdated ? t('status.outdated') : t(`status.${state}`)}
                  </Badge>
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
                {outdated && !superseded ? (
                  <p className="mt-1 text-small text-text-secondary">{t('outdatedHint')}</p>
                ) : null}
                {gone ? <p className="mt-1 text-small text-text-secondary">{t(gone)}</p> : null}
                {state === 'expired' && !gone && !superseded ? (
                  <p className="mt-1 text-small text-text-muted">{t('expiredHint')}</p>
                ) : null}
              </div>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                {state === 'done' && item.downloadUrl ? (
                  <a
                    href={item.downloadUrl}
                    download={item.fileName ?? true}
                    onClick={(e) => {
                      e.preventDefault();
                      void download(item, item.downloadUrl!);
                    }}
                    className={buttonClass({
                      variant: outdated ? 'secondary' : 'primary',
                      size: 'sm',
                    })}
                    aria-label={t('downloadName', { name })}
                  >
                    <Download size={16} aria-hidden="true" />
                    {t('download')}
                  </a>
                ) : null}
                {again ? (
                  <Button
                    size="sm"
                    variant={outdated ? 'primary' : 'secondary'}
                    icon={RotateCcw}
                    onClick={(e) => onRetry(item, e.detail)}
                    aria-label={t(outdated ? 'remakeName' : 'retryName', { name })}
                  >
                    {t(outdated ? 'remake' : 'retry')}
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
