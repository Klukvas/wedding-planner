'use client';

import type { Locale } from '@wp/config/locales';
import type { StudioWeddingRow } from '@wp/core/contracts/studio';
import {
  Archive,
  ArchiveRestore,
  Copy,
  Download,
  KeyRound,
  MailPlus,
  MoreHorizontal,
  SquareArrowOutUpRight,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { IconButton } from '@/components/ui/icon-button';
import { Menu, MenuItem } from '@/components/ui/menu';
import { GuardedLink } from '@/lib/unsaved';
import { longDate } from '@/lib/format';
import { nextStep, stageOf, stepHref, type Stage } from './model';

export const coupleLabel = (row: StudioWeddingRow, and: string) =>
  `${row.partner1Name} ${and} ${row.partner2Name}`;

export const weddingHref = (row: StudioWeddingRow) => `/app/w/${row.id}/overview`;

export function useDate() {
  const locale = useLocale() as Locale;
  return (date: string) => longDate(date, locale);
}

export function Countdown({ days }: { days: number }) {
  const t = useTranslations('studio.dashboard');
  return <>{days > 0 ? t('inDays', { days }) : t(days === 0 ? 'today' : 'passed')}</>;
}

const TONES: Record<Stage['key'], BadgeTone> = {
  archived: 'neutral',
  readOnly: 'neutral',
  overLimit: 'warn',
  past: 'neutral',
  preparing: 'neutral',
  running: 'ok',
  lastMonth: 'warn',
  deadline: 'warn',
};

export function StageBadge({ row }: { row: StudioWeddingRow }) {
  const t = useTranslations('studio.stage');
  const stage = stageOf(row);
  return (
    <Badge tone={TONES[stage.key]}>
      {stage.key === 'deadline' ? t('deadline', { days: stage.days }) : t(stage.key)}
    </Badge>
  );
}

export interface RowActions {
  onInvite: (row: StudioWeddingRow) => void;
  onDuplicate?: (row: StudioWeddingRow) => void;
  onExport: (ids: readonly string[]) => void;
  /** Absent: the studio may not change anything now. */
  onArchive?: (row: StudioWeddingRow, archived: boolean) => void;
}

export function NextStepCell({
  row,
  onInvite,
}: { row: StudioWeddingRow } & Pick<RowActions, 'onInvite'>) {
  const t = useTranslations('studio.next');
  const step = nextStep(row);
  if (!step) return <span className="text-text-muted">—</span>;
  const label = t(step.key, { count: 'count' in step ? (step.count ?? 0) : 0 });
  const look =
    'inline-flex items-center rounded-xs text-left underline decoration-line-strong underline-offset-3 hover:decoration-text max-md:min-h-11 pointer-fine:min-h-6';
  if (step.key === 'inviteCouple') {
    return (
      <button type="button" className={look} onClick={() => onInvite(row)}>
        {label}
      </button>
    );
  }
  const href = stepHref(row, step);
  return href ? (
    <GuardedLink href={href} className={look}>
      {label}
    </GuardedLink>
  ) : (
    <span className="text-text-muted">{label}</span>
  );
}

export function RowMenu({
  row,
  onInvite,
  onDuplicate,
  onExport,
  onArchive,
}: { row: StudioWeddingRow } & RowActions) {
  const t = useTranslations('studio.dashboard');
  const common = useTranslations('common');
  return (
    <Menu
      align="end"
      trigger={
        <IconButton
          size="sm"
          icon={MoreHorizontal}
          label={t('actionsFor', { couple: coupleLabel(row, common('and')) })}
        />
      }
    >
      <MenuItem asChild>
        <GuardedLink href={weddingHref(row)}>
          <SquareArrowOutUpRight size={16} aria-hidden="true" />
          {t('open')}
        </GuardedLink>
      </MenuItem>
      <MenuItem asChild>
        <GuardedLink href={`/app/w/${row.id}/settings/access`}>
          <KeyRound size={16} aria-hidden="true" />
          {t('access')}
        </GuardedLink>
      </MenuItem>
      {!row.hasCouple && row.status === 'active' ? (
        <MenuItem icon={MailPlus} onSelect={() => onInvite(row)}>
          {t('inviteCouple')}
        </MenuItem>
      ) : null}
      {onDuplicate ? (
        <MenuItem icon={Copy} onSelect={() => onDuplicate(row)}>
          {t('duplicate')}
        </MenuItem>
      ) : null}
      <MenuItem icon={Download} onSelect={() => onExport([row.id])}>
        {t('exportOne')}
      </MenuItem>
      {onArchive && row.status !== 'archived' ? (
        <MenuItem icon={Archive} onSelect={() => onArchive(row, true)}>
          {t('archiveOne')}
        </MenuItem>
      ) : null}
      {onArchive && row.archivedByStudio ? (
        <MenuItem icon={ArchiveRestore} onSelect={() => onArchive(row, false)}>
          {t('restoreOne')}
        </MenuItem>
      ) : null}
    </Menu>
  );
}
