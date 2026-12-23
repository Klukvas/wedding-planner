'use client';

import type { StudioWeddingRow } from '@wp/core/contracts/studio';
import { useTranslations } from 'next-intl';
import type { KeyboardEvent } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { cx } from '@/components/ui/cx';
import { Meter } from '@/components/ui/meter';
import { Table, TableHead, Td, Th, Tr } from '@/components/ui/table';
import { GuardedLink } from '@/lib/unsaved';
import {
  Countdown,
  coupleLabel,
  NextStepCell,
  RowMenu,
  StageBadge,
  useDate,
  weddingHref,
  type RowActions,
} from './cells';
import type { Filters, Sort } from './model';

interface ListProps extends RowActions {
  rows: readonly StudioWeddingRow[];
  selected: ReadonlySet<string>;
  onSelect: (ids: readonly string[], on: boolean) => void;
}

function Answered({ row, bar }: { row: StudioWeddingRow; bar: string }) {
  const t = useTranslations('studio.dashboard');
  if (row.answeredPercent === null) return <span className="text-text-muted">{t('noGuests')}</span>;
  return (
    <span className="flex items-center gap-3">
      <Meter yes={row.respondedHouseholds} total={row.households} className={cx('w-24', bar)} />
      <span className="tabular-nums">{t('percent', { value: row.answeredPercent })}</span>
    </span>
  );
}

/** Arrows walk the rows, x ticks the focused one; Enter opens it like any link. */
function onTableKey(event: KeyboardEvent<HTMLElement>, toggle: (id: string) => void) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const row = (event.target as HTMLElement).closest<HTMLElement>('[data-row]');
  if (!row) return;
  if (event.key === 'x') {
    event.preventDefault();
    toggle(row.dataset.row!);
    return;
  }
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  const links = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-row-link]')];
  const next = links[links.indexOf(row.querySelector<HTMLElement>('[data-row-link]')!) + step];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

export function WeddingTable({
  rows,
  selected,
  onSelect,
  filters,
  onSort,
  ...actions
}: ListProps & { filters: Filters; onSort: (sort: Sort) => void }) {
  const t = useTranslations('studio.dashboard');
  const common = useTranslations('common');
  const date = useDate();
  const ids = rows.map((row) => row.id);
  const ticked = ids.filter((id) => selected.has(id)).length;
  const sortable = (sort: Sort) => ({
    sort:
      filters.sort === sort
        ? filters.dir === 'asc'
          ? ('ascending' as const)
          : ('descending' as const)
        : null,
    onSort: () => onSort(sort),
  });
  return (
    <div
      role="presentation"
      onKeyDown={(event) => onTableKey(event, (id) => onSelect([id], !selected.has(id)))}
    >
      <Table aria-label={t('table')}>
        <TableHead>
          <Th className="w-10">
            <Checkbox
              aria-label={t('selectAll')}
              checked={ticked > 0 && ticked === ids.length}
              indeterminate={ticked > 0 && ticked < ids.length}
              onChange={(event) => onSelect(ids, event.target.checked)}
            />
          </Th>
          <Th {...sortable('name')}>{t('couple')}</Th>
          <Th {...sortable('date')}>{t('date')}</Th>
          <Th>{t('stage')}</Th>
          <Th {...sortable('answered')}>{t('answered')}</Th>
          <Th numeric {...sortable('unseated')}>
            {t('unseated')}
          </Th>
          <Th numeric {...sortable('not_sent')} className="max-lg:hidden">
            {t('notSent')}
          </Th>
          <Th className="max-lg:hidden">{t('nextStep')}</Th>
          <Th className="w-10">
            <span className="sr-only">{t('actions')}</span>
          </Th>
        </TableHead>
        <tbody>
          {rows.map((row) => {
            const couple = coupleLabel(row, common('and'));
            return (
              <Tr
                key={row.id}
                data-row={row.id}
                selected={selected.has(row.id)}
                className="hover:bg-surface-group aria-selected:hover:bg-accent-soft [&>td]:h-14 [&>td]:py-2"
              >
                <Td>
                  <Checkbox
                    aria-label={t('select', { couple })}
                    checked={selected.has(row.id)}
                    onChange={(event) => onSelect([row.id], event.target.checked)}
                  />
                </Td>
                <Td className="min-w-48 wrap-anywhere !whitespace-normal">
                  <GuardedLink
                    href={weddingHref(row)}
                    data-row-link
                    className="block rounded-xs text-body font-medium hover:underline"
                  >
                    {couple}
                  </GuardedLink>
                  <span className="block text-caption text-text-muted">{row.city}</span>
                </Td>
                <Td>
                  <span className="block font-medium tabular-nums">{date(row.date)}</span>
                  <span className="block text-caption text-text-muted tabular-nums">
                    <Countdown days={row.daysLeft} />
                  </span>
                </Td>
                <Td>
                  <StageBadge row={row} />
                </Td>
                <Td>
                  <Answered row={row} bar="max-lg:hidden" />
                </Td>
                <Td numeric>{row.households === 0 ? '—' : row.unseated}</Td>
                <Td numeric className="max-lg:hidden">
                  {row.households === 0 ? '—' : row.notSent}
                </Td>
                <Td className="!whitespace-normal max-lg:hidden">
                  <NextStepCell row={row} onInvite={actions.onInvite} />
                </Td>
                <Td>
                  <RowMenu row={row} {...actions} />
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
    </div>
  );
}

export function WeddingCards({ rows, selected, onSelect, ...actions }: ListProps) {
  const t = useTranslations('studio.dashboard');
  const common = useTranslations('common');
  const date = useDate();
  return (
    <ul className="grid grid-cols-1 gap-3">
      {rows.map((row) => {
        const couple = coupleLabel(row, common('and'));
        return (
          <li
            key={row.id}
            className={cx(
              'rounded-l border border-line bg-surface py-2 pr-2 pl-1',
              selected.has(row.id) && 'bg-accent-soft',
            )}
          >
            <div className="flex items-start gap-1">
              <Checkbox
                aria-label={t('select', { couple })}
                checked={selected.has(row.id)}
                onChange={(event) => onSelect([row.id], event.target.checked)}
              />
              <GuardedLink
                href={weddingHref(row)}
                className="min-w-0 flex-1 rounded-s py-1.5 wrap-anywhere"
              >
                <span className="block text-body-touch font-medium">{couple}</span>
                <span className="block text-small text-text-muted tabular-nums">
                  {date(row.date)} · <Countdown days={row.daysLeft} />
                </span>
                <span className="block text-small text-text-muted">{row.city}</span>
              </GuardedLink>
              <RowMenu row={row} {...actions} />
            </div>
            <div className="mt-1 grid gap-2 pr-2 pl-12 text-small">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StageBadge row={row} />
                <Answered row={row} bar="" />
              </div>
              {row.households > 0 ? (
                <p className="text-text-muted tabular-nums">
                  {t('cardCounts', { unseated: row.unseated, notSent: row.notSent })}
                </p>
              ) : null}
              <NextStepCell row={row} onInvite={actions.onInvite} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
