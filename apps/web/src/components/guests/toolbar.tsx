'use client';

import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { GuestListDto } from '@wp/core/contracts/guests';
import { SlidersHorizontal } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, type Ref } from 'react';
import { eventName, localized } from '@/components/events/event-text';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Chip, ChipGroup } from '@/components/ui/chips';
import { Field } from '@/components/ui/field';
import { SearchInput } from '@/components/ui/input';
import { Popover } from '@/components/ui/popover';
import { Select } from '@/components/ui/select';
import { Sheet } from '@/components/ui/sheet';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';
import { useMediaQuery } from '@/components/ui/use-media-query';
import { applyFilters, guestCount, QUICK, type Extra, type Filters } from './filtering';
import { AGE_GROUP_ORDER, SIDE_ORDER } from './model';

export function useEventLabel() {
  const t = useTranslations('events.kind');
  const locale = useLocale() as Locale;
  return (event: Pick<EventDto, 'kind' | 'title'>) => eventName(event, locale, (kind) => t(kind));
}

export function EventTabs({
  events,
  list,
  value,
  onChange,
}: {
  events: readonly EventDto[];
  list: GuestListDto;
  value: string | null;
  onChange: (eventId: string | null) => void;
}) {
  const t = useTranslations('guests');
  const label = useEventLabel();
  if (events.length < 2) return null;
  return (
    <Tabs
      value={value ?? 'all'}
      onValueChange={(next) => onChange(next === 'all' ? null : next)}
      className="mb-4"
    >
      <TabList aria-label={t('eventTabs')}>
        <Tab value="all" count={list.totals.guests}>
          {t('all')}
        </Tab>
        {events.map((event) => (
          <Tab
            key={event.id}
            value={event.id}
            count={list.counters.find((c) => c.eventId === event.id)?.invited ?? 0}
          >
            {label(event)}
          </Tab>
        ))}
      </TabList>
      {/* The list below is the panel of every tab; these give aria-controls a target. */}
      {['all', ...events.map((event) => event.id)].map((id) => (
        <TabPanel key={id} value={id} forceMount hidden />
      ))}
    </Tabs>
  );
}

const ANY = 'any';

function FilterFields({
  list,
  events,
  filters,
  onExtra,
  deleted,
  onDeleted,
  partners,
}: {
  list: GuestListDto;
  events: readonly EventDto[];
  filters: Filters;
  onExtra: (extra: Extra) => void;
  deleted: boolean;
  onDeleted: (deleted: boolean) => void;
  partners: readonly [string, string];
}) {
  const t = useTranslations('guests');
  const locale = useLocale() as Locale;
  const label = useEventLabel();
  const { extra } = filters;
  const set = <K extends keyof Extra>(key: K, value: Extra[K] | undefined) => {
    const next = { ...extra, [key]: value };
    if (value === undefined) delete next[key];
    onExtra(next);
  };
  const select = <K extends 'side' | 'group' | 'tag' | 'age' | 'dish'>(
    key: K,
    title: string,
    options: { value: string; label: string }[],
  ) =>
    options.length === 0 ? null : (
      <Field label={title}>
        <Select
          value={extra[key] ?? ANY}
          onValueChange={(value) => set(key, value === ANY ? undefined : (value as Extra[K]))}
          options={[{ value: ANY, label: t('filters.any') }, ...options]}
        />
      </Field>
    );
  const dishes = events
    .filter((e) => !filters.eventId || e.id === filters.eventId)
    .flatMap((e) =>
      e.menu.map((o) => ({
        value: o.id,
        label: filters.eventId
          ? localized(o.label, locale)
          : `${localized(o.label, locale)} · ${label(e)}`,
      })),
    );
  const flag = (key: 'transfer' | 'lodging' | 'plusOne' | 'notInvited', title: string) => (
    <Checkbox
      label={title}
      checked={Boolean(extra[key])}
      onChange={(event) => set(key, event.target.checked ? true : undefined)}
    />
  );
  const tri = (key: 'opened' | 'responded', title: string) => (
    <Field label={title}>
      <Select
        value={extra[key] === undefined ? ANY : extra[key] ? 'yes' : 'no'}
        onValueChange={(value) => set(key, value === ANY ? undefined : value === 'yes')}
        options={[
          { value: ANY, label: t('filters.any') },
          { value: 'yes', label: t('filters.yes') },
          { value: 'no', label: t('filters.no') },
        ]}
      />
    </Field>
  );

  return (
    <div className="grid gap-3 md:grid-cols-2 md:items-start">
      {select(
        'side',
        t('filters.side'),
        SIDE_ORDER.map((side) => ({
          value: side,
          label:
            side === 'both'
              ? t('side.both')
              : t('side.of', { name: partners[side === 'partner1' ? 0 : 1] }),
        })),
      )}
      {select(
        'group',
        t('filters.group'),
        list.groups.map((group) => ({ value: group, label: group })),
      )}
      {select(
        'tag',
        t('filters.tag'),
        list.tags.map((tag) => ({ value: tag, label: tag })),
      )}
      {select('age', t('filters.age'), [
        { value: 'children', label: t('filters.allChildren') },
        ...AGE_GROUP_ORDER.map((age) => ({ value: age, label: t(`age.${age}`) })),
      ])}
      {select('dish', t('filters.dish'), dishes)}
      {tri('opened', t('filters.opened'))}
      {tri('responded', t('filters.responded'))}
      <div className="md:col-span-2">
        {flag('transfer', t('filters.transfer'))}
        {flag('lodging', t('filters.lodging'))}
        {flag('plusOne', t('filters.plusOne'))}
        {events.length > 0 ? flag('notInvited', t('filters.notInvited')) : null}
        <Checkbox
          label={t('filters.deleted')}
          checked={deleted}
          onChange={(event) => onDeleted(event.target.checked)}
        />
      </div>
    </div>
  );
}

export function Toolbar({
  list,
  events,
  filters,
  onChange,
  deleted,
  onDeleted,
  partners,
  seats,
  seated,
  searchRef,
  onToList,
}: {
  list: GuestListDto;
  events: readonly EventDto[];
  filters: Filters;
  onChange: (filters: Filters) => void;
  deleted: boolean;
  onDeleted: (deleted: boolean) => void;
  partners: readonly [string, string];
  /** Whether anyone is seated yet; without that everyone lacks a seat and the chip says nothing. */
  seats: boolean;
  seated: ReadonlySet<string>;
  searchRef: Ref<HTMLInputElement>;
  /** Arrow down from the search field. */
  onToList: () => void;
}) {
  const t = useTranslations('guests');
  const desktop = useMediaQuery('(min-width: 56.25rem)');
  const active = Object.keys(filters.extra).length + (deleted ? 1 : 0);

  // Counts follow the event in view and ignore search and the other filters.
  const counts = useMemo(
    () =>
      new Map(
        QUICK.map((quick) => [
          quick,
          guestCount(
            applyFilters(
              list.households,
              { search: '', extra: {}, eventId: filters.eventId, quick },
              seated,
            ),
          ),
        ]),
      ),
    [list.households, filters.eventId, seated],
  );
  const chips = QUICK.filter(
    (quick) =>
      quick === filters.quick ||
      // Chips that would only ever show an empty list are left out.
      (quick === 'noSeat'
        ? seats && (counts.get(quick) ?? 0) > 0
        : quick !== 'declined' || (counts.get(quick) ?? 0) > 0),
  );

  const trigger = (
    <Button size="sm" icon={SlidersHorizontal} className="h-9 !rounded-pill max-md:h-11">
      {active > 0 ? t('filtersCount', { count: active }) : t('filtersButton')}
    </Button>
  );
  const fields = (
    <FilterFields
      list={list}
      events={events}
      filters={filters}
      onExtra={(extra) => onChange({ ...filters, extra })}
      deleted={deleted}
      onDeleted={onDeleted}
      partners={partners}
    />
  );

  return (
    <div className="mb-3 flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
      <SearchInput
        ref={searchRef}
        value={filters.search}
        onValueChange={(search) => onChange({ ...filters, search })}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && filters.search) {
            event.preventDefault();
            onChange({ ...filters, search: '' });
          }
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            onToList();
          }
        }}
        placeholder={t('searchPlaceholder')}
        aria-label={t('searchPlaceholder')}
        className="md:w-75"
      />
      <ChipGroup label={t('quickFilters')} className="min-w-0">
        {deleted
          ? null
          : chips.map((quick) => (
              <Chip
                key={quick}
                active={filters.quick === quick}
                count={counts.get(quick)}
                onClick={() =>
                  onChange({ ...filters, quick: filters.quick === quick ? null : quick })
                }
              >
                {t(`quick.${quick}`)}
              </Chip>
            ))}
        {desktop ? (
          <Popover trigger={trigger} label={t('filtersButton')} className="w-120" align="end">
            <div className="max-h-[min(560px,var(--radix-popover-content-available-height))] overflow-y-auto p-0.5">
              {fields}
            </div>
          </Popover>
        ) : (
          <Sheet trigger={trigger} title={t('filtersButton')}>
            {fields}
          </Sheet>
        )}
      </ChipGroup>
    </div>
  );
}
