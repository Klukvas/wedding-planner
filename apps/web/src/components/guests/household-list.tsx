'use client';

import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { GuestDto, HouseholdDto } from '@wp/core/contracts/guests';
import { Ellipsis, MessageCircle, Pencil, Send, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import {
  memo,
  useEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useMemo,
} from 'react';
import { localized } from '@/components/events/event-text';
import { Tag } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { cx } from '@/components/ui/cx';
import { IconButton } from '@/components/ui/icon-button';
import { Menu, MenuItem } from '@/components/ui/menu';
import { eventState, guestName } from './model';
import { OverallState, StageBadge, State } from './status';

export type RowAction = 'open' | 'edit' | 'send' | 'delete';

export interface ListColumns {
  /** Events with a column of their own; empty means one summary column. */
  events: readonly EventDto[];
  /** The event whose dish and table are shown; all events otherwise. */
  eventId: string | null;
  seats: boolean;
}

export interface HouseholdListProps {
  households: readonly HouseholdDto[];
  allEvents: readonly EventDto[];
  columns: ListColumns;
  selected: ReadonlySet<string>;
  canWrite: boolean;
  canDelete: boolean;
  /** Lists deleted households: rows offer restoring instead of opening. */
  deleted?: boolean;
  partners: readonly [string, string];
  onToggle: (householdId: string) => void;
  onToggleAll: () => void;
  onAction: (action: RowAction, household: HouseholdDto) => void;
  onRestore?: (household: HouseholdDto) => void;
  /** Households with a deletion under way. */
  removing?: ReadonlySet<string>;
}

function useDishNames(events: readonly EventDto[]) {
  const locale = useLocale() as Locale;
  // A new map on every render would repaint every memoised household.
  return useMemo(
    () =>
      new Map(
        events.flatMap((e) => e.menu.map((o) => [o.id, localized(o.label, locale)] as const)),
      ),
    [events, locale],
  );
}

const nameButton =
  'min-w-0 rounded-s text-left wrap-anywhere -outline-offset-2 hover:underline hover:decoration-line-strong hover:underline-offset-3';

const GuestRow = memo(function GuestRow({
  household,
  guest,
  columns,
  dishes,
  deleted,
  selectable,
  onAction,
}: {
  household: HouseholdDto;
  guest: GuestDto;
  columns: ListColumns;
  dishes: ReadonlyMap<string, string>;
  deleted: boolean;
  selectable: boolean;
  onAction: HouseholdListProps['onAction'];
}) {
  const t = useTranslations('guests');
  const { events, eventId } = columns;
  const response = guest.responses.find(
    (r) => r.status === 'attending' && r.menuOptionId && (!eventId || r.eventId === eventId),
  );
  const dish = response?.menuOptionId ? dishes.get(response.menuOptionId) : undefined;
  const table = guest.seats.find((s) => !eventId || s.eventId === eventId)?.tableLabel;
  const name = guestName(guest);
  const tags = (
    <>
      {guest.ageGroup !== 'adult' ? (
        <Tag className="ml-2">{t(`ageTag.${guest.ageGroup}`)}</Tag>
      ) : null}
      {guest.isPlusOne ? <Tag className="ml-2">+1</Tag> : null}
      {guest.hasDietary ? <Tag className="ml-2">{t('dietaryTag')}</Tag> : null}
    </>
  );
  const only = eventId ?? (events.length === 1 ? events[0]!.id : null);
  const meta = [dish, table ? t('tableShort', { table }) : null].filter(Boolean).join(' · ');

  return (
    <div
      role="row"
      className="row-grid relative mx-4 flex min-h-12 items-center gap-3 border-t border-line py-2 md:mx-0 md:grid md:min-h-8 md:gap-0 md:border-line-soft md:py-0 md:pointer-coarse:min-h-12"
    >
      {selectable ? <span role="cell" className="max-md:hidden" /> : null}
      <span role="cell" className="min-w-0 flex-1 md:px-3 md:py-1">
        {deleted ? (
          <span className="wrap-anywhere">{name}</span>
        ) : (
          <button
            type="button"
            data-nav="guest"
            onClick={() => onAction('open', household)}
            className={cx(nameButton, 'text-body-touch after:absolute after:inset-0 md:text-small')}
          >
            {name}
          </button>
        )}
        {tags}
        {meta ? <span className="block text-caption text-text-muted md:hidden">{meta}</span> : null}
      </span>
      <span role="cell" className="shrink-0 md:hidden">
        {only ? (
          <State state={eventState(household, guest, only)} />
        ) : (
          <OverallState household={household} guest={guest} />
        )}
      </span>
      {events.length > 0 ? (
        events.map((event) => (
          <span role="cell" key={event.id} className="hidden px-3 md:block">
            <State state={eventState(household, guest, event.id)} />
          </span>
        ))
      ) : (
        <span role="cell" className="hidden px-3 md:block">
          <OverallState household={household} guest={guest} />
        </span>
      )}
      <span role="cell" className="hidden truncate px-3 text-text-secondary lg:block">
        {dish ?? <span className="text-text-muted">—</span>}
      </span>
      {columns.seats ? (
        <span role="cell" className="hidden truncate px-3 text-right tabular-nums md:block">
          {table ?? <span className="text-text-muted">—</span>}
        </span>
      ) : null}
    </div>
  );
});

const HouseholdBlock = memo(function HouseholdBlock({
  household,
  columns,
  dishes,
  selected,
  canWrite,
  canDelete,
  deleted,
  busy,
  partners,
  onToggle,
  onAction,
  onRestore,
}: Pick<
  HouseholdListProps,
  'columns' | 'canWrite' | 'canDelete' | 'partners' | 'onToggle' | 'onAction' | 'onRestore'
> & {
  household: HouseholdDto;
  dishes: ReadonlyMap<string, string>;
  selected: boolean;
  deleted: boolean;
  busy: boolean;
}) {
  const t = useTranslations('guests');
  const first = household.guests[0];
  const group =
    first?.groupName ??
    (first?.side
      ? first.side === 'both'
        ? t('side.both')
        : t('side.of', { name: partners[first.side === 'partner1' ? 0 : 1] })
      : null);

  return (
    <div
      role="rowgroup"
      data-household={household.id}
      style={{ '--rows': household.guests.length } as CSSProperties}
      className={cx(
        'rounded-l border border-line bg-surface pb-1 [content-visibility:auto] [contain-intrinsic-block-size:auto_calc(64px+57px*var(--rows))]',
        'md:rounded-none md:border-x-0 md:border-t md:border-b-0 md:border-line-strong md:pb-0 md:[contain-intrinsic-block-size:auto_calc(37px+33px*var(--rows))]',
        selected && 'border-accent bg-accent-soft/40 md:border-line-strong',
      )}
    >
      <div
        role="row"
        data-group
        className={cx(
          'flex min-h-14 items-center gap-1 pr-2 md:min-h-9 md:bg-surface-group md:pr-3',
          !canWrite && 'pl-4 md:pl-3',
          selected && 'md:bg-accent-soft',
        )}
      >
        {canWrite && !deleted ? (
          <span role="cell" className="flex w-11 shrink-0 justify-center">
            <Checkbox
              checked={selected}
              onChange={() => onToggle(household.id)}
              aria-label={t('selectHousehold', { name: household.name })}
            />
          </span>
        ) : null}
        <span
          role="cell"
          className={cx(
            'relative flex min-h-11 min-w-0 flex-1 items-center self-stretch md:min-h-0 md:pointer-coarse:min-h-11',
            deleted && 'pl-4 md:pl-3',
          )}
        >
          <span className="flex flex-col md:flex-row md:items-baseline md:gap-3">
            {deleted ? (
              <span className="font-medium wrap-anywhere">{household.name}</span>
            ) : (
              <button
                type="button"
                data-nav="household"
                onClick={() => onAction('open', household)}
                className={cx(
                  nameButton,
                  'text-body-touch font-medium after:absolute after:inset-0 md:text-small',
                )}
              >
                {household.name}
              </button>
            )}
            {group ? <span className="text-caption text-text-muted">{group}</span> : null}
            {/* Beside the name it would squeeze it into a column of letters on a phone. */}
            {deleted ? null : (
              <span className="self-start md:hidden">
                <StageBadge household={household} />
              </span>
            )}
          </span>
        </span>
        <span role="cell" className="flex shrink-0 items-center gap-2">
          {household.message ? (
            <MessageCircle size={14} aria-label={t('hasMessage')} className="text-text-muted" />
          ) : null}
          {deleted ? null : (
            <span className="max-md:hidden">
              <StageBadge household={household} />
            </span>
          )}
          {deleted && canWrite && onRestore ? (
            <button
              type="button"
              data-restore
              onClick={() => onRestore(household)}
              className="min-h-8 rounded-s px-2 text-small text-link underline decoration-link/40 underline-offset-3 hover:decoration-link max-md:min-h-11"
            >
              {t('restore')}
            </button>
          ) : null}
          {!deleted && canWrite ? (
            <span className="md:hidden">
              <Menu
                align="end"
                // Above the toasts, or an error that stays on screen hides "delete".
                className="z-70"
                trigger={
                  <IconButton
                    icon={Ellipsis}
                    label={t('actionsFor', { name: household.name })}
                    loading={busy}
                  />
                }
              >
                <MenuItem icon={Send} onSelect={() => onAction('send', household)}>
                  {t('actions.send')}
                </MenuItem>
                <MenuItem icon={Pencil} onSelect={() => onAction('edit', household)}>
                  {t('actions.edit')}
                </MenuItem>
                {canDelete ? (
                  <MenuItem
                    icon={Trash2}
                    tone="danger"
                    disabled={busy}
                    onSelect={() => onAction('delete', household)}
                  >
                    {t('actions.delete')}
                  </MenuItem>
                ) : null}
              </Menu>
            </span>
          ) : null}
        </span>
      </div>
      {household.guests.map((guest) => (
        <GuestRow
          key={guest.id}
          household={household}
          guest={guest}
          columns={columns}
          dishes={dishes}
          deleted={deleted}
          selectable={canWrite && !deleted}
          onAction={onAction}
        />
      ))}
    </div>
  );
});

/** Arrows walk the names, Home and End jump, "x" ticks the household; Enter opens natively. */
function useRovingRows(onToggle: (householdId: string) => void) {
  const root = useRef<HTMLDivElement>(null);

  const rows = () => Array.from(root.current?.querySelectorAll<HTMLElement>('[data-nav]') ?? []);
  const boxOf = (element: HTMLElement) =>
    element
      .closest('[data-household]')
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? null;

  // One name is in the Tab order, with the checkbox of its household: 500 guests would
  // otherwise be 700 stops between the search field and the next part of the page.
  const settle = (current: HTMLElement | undefined) => {
    if (!current) return;
    for (const row of rows()) row.tabIndex = row === current ? 0 : -1;
    const own = boxOf(current);
    root.current
      ?.querySelectorAll<HTMLInputElement>('[data-household] input[type="checkbox"]')
      .forEach((box) => (box.tabIndex = box === own ? 0 : -1));
  };

  useEffect(() => {
    const list = rows();
    // Filtering may remove the row that held the tab stop; the first one takes it over.
    settle(
      list.find((row) => row === document.activeElement) ??
        list.find((r) => r.tabIndex === 0) ??
        list[0],
    );
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    const list = rows();
    const own =
      target.dataset.nav !== undefined
        ? target
        : target.closest('[data-household]')?.querySelector<HTMLElement>('[data-nav="household"]');
    const at = own ? list.indexOf(own) : -1;
    if (at < 0) return;
    const next = {
      ArrowDown: list[at + 1],
      ArrowUp: list[at - 1],
      Home: list[0],
      End: list.at(-1),
    }[event.key];
    if (next) {
      event.preventDefault();
      settle(next);
      next.focus();
    } else if (event.key === 'x' || event.key === 'X' || event.key === 'ч') {
      const id = target.closest<HTMLElement>('[data-household]')?.dataset.household;
      if (id) onToggle(id);
    }
  };

  return {
    root,
    onKeyDown,
    onFocus: (event: { target: EventTarget }) => {
      const target = event.target as HTMLElement;
      if (target.dataset.nav !== undefined) settle(target);
    },
  };
}

function ColumnHeader({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <span
      role="columnheader"
      className={cx('truncate px-3 text-caption text-text-muted', className)}
    >
      {children}
    </span>
  );
}

export function HouseholdList(props: HouseholdListProps & { eventLabel: (e: EventDto) => string }) {
  const { households, columns, selected, canWrite, deleted = false } = props;
  const t = useTranslations('guests');
  const dishes = useDishNames(props.allEvents);
  const { root, onKeyDown, onFocus } = useRovingRows(props.onToggle);
  const selectable = canWrite && !deleted;

  const stateColumns = Math.max(1, columns.events.length);
  const template = (nameWidth: string, stateWidth: string, dish: boolean) =>
    [
      selectable ? '44px' : null,
      `minmax(${nameWidth}, 2fr)`,
      `repeat(${stateColumns}, minmax(${stateWidth}, 1fr))`,
      dish ? 'minmax(110px, 1fr)' : null,
      columns.seats ? '72px' : null,
    ]
      .filter(Boolean)
      .join(' ');
  const all = households.length > 0 && households.every((h) => selected.has(h.id));

  return (
    <div
      ref={root}
      role="table"
      aria-label={t('title')}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      style={
        {
          '--cols-md': template('150px', '84px', false),
          '--cols-lg': template('200px', '104px', true),
        } as CSSProperties
      }
      className="guest-rows grid gap-3 md:block md:gap-0 md:border md:border-line md:bg-surface [&_.row-grid]:md:grid-cols-(--cols-md) [&_.row-grid]:lg:grid-cols-(--cols-lg)"
    >
      <div
        role="rowgroup"
        className="sticky top-0 z-10 hidden bg-surface shadow-[0_1px_0_var(--color-line-strong)] md:block"
      >
        <div role="row" className="row-grid grid h-9 items-center">
          {selectable ? (
            <span role="columnheader" className="flex justify-center">
              <Checkbox
                checked={all}
                indeterminate={!all && selected.size > 0}
                onChange={props.onToggleAll}
                aria-label={t('selectAll')}
              />
            </span>
          ) : null}
          <ColumnHeader>{t('columns.name')}</ColumnHeader>
          {columns.events.length > 0 ? (
            columns.events.map((event) => (
              <ColumnHeader key={event.id}>{props.eventLabel(event)}</ColumnHeader>
            ))
          ) : (
            <ColumnHeader>{t('columns.reply')}</ColumnHeader>
          )}
          <ColumnHeader className="hidden lg:block">{t('columns.dish')}</ColumnHeader>
          {columns.seats ? (
            <ColumnHeader className="text-right">{t('columns.table')}</ColumnHeader>
          ) : null}
        </div>
      </div>
      {households.map((household) => (
        <HouseholdBlock
          key={household.id}
          household={household}
          columns={columns}
          dishes={dishes}
          selected={selected.has(household.id)}
          canWrite={canWrite}
          canDelete={props.canDelete}
          deleted={deleted}
          busy={props.removing?.has(household.id) ?? false}
          partners={props.partners}
          onToggle={props.onToggle}
          onAction={props.onAction}
          onRestore={props.onRestore}
        />
      ))}
    </div>
  );
}
