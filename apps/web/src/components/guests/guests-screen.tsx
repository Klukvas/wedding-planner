'use client';

import { useQueryClient } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventListDto } from '@wp/core/contracts/events';
import type { GuestListDto, HouseholdDto } from '@wp/core/contracts/guests';
import { Download, Plus, Upload } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Sprig } from '@/components/botanical/olive-branch';
import { Button, ButtonLink } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/inline-error';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { useLiveFeed } from '@/lib/query/live';
import { useErrorText } from '@/lib/query/use-error-text';
import { BulkBar } from './bulk-bar';
import { EventSummary } from './event-summary';
import { ExportDialog } from './export-dialog';
import { focusWhenClear, nearest, rowTarget } from './focus';
import { seatedEventIds } from './model';
import { applyFilters, guestCount, NO_FILTERS, QUICK, type Filters, type Quick } from './filtering';
import { HouseholdList, type RowAction } from './household-list';
import { HouseholdPanel, type PanelAccess, type PanelMode } from './household-panel';
import {
  guestKeys,
  useDeletedGuests,
  useEvents,
  useGuestList,
  useRefreshGuests,
  useStoreHousehold,
  weddingPath,
} from './queries';
import { MergeDialog, SplitDialog } from './split-merge';
import { EventTabs, Toolbar, useEventLabel } from './toolbar';

export interface GuestsScreenProps {
  weddingId: string;
  timezone: string;
  defaultLocale: Locale;
  locales: readonly Locale[];
  partners: readonly [string, string];
  access: PanelAccess;
  archived: boolean;
  initialList: GuestListDto;
  initialEvents: EventListDto;
}

interface Panel {
  /** null: a new household. */
  id: string | null;
  mode: PanelMode;
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) &&
  (target as HTMLInputElement).type !== 'checkbox';

export function GuestsScreen(props: GuestsScreenProps) {
  const { weddingId, access } = props;
  const t = useTranslations('guests');
  const errorText = useErrorText();
  const toast = useToast();
  const client = useQueryClient();
  const params = useSearchParams();
  const label = useEventLabel();

  const list = useGuestList(weddingId, props.initialList).data;
  const events = useEvents(weddingId, props.initialEvents).data.events;
  const store = useStoreHousehold(weddingId);
  const refresh = useRefreshGuests(weddingId);
  // Only the queries are read again: an open form keeps what was typed into it.
  useLiveFeed(weddingId, () => void refresh());

  const [filters, setFilters] = useState<Filters>(() => {
    const quick = params.get('filter');
    const event = params.get('event');
    return {
      ...NO_FILTERS,
      quick: QUICK.includes(quick as Quick) ? (quick as Quick) : null,
      eventId: events.some((e) => e.id === event) ? event : null,
    };
  });
  const [deleted, setDeleted] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [panel, setPanel] = useState<Panel | null>(() => {
    const id = params.get('household');
    if (id) return { id, mode: 'view' };
    return params.has('new') && access.write ? { id: null, mode: 'edit' } : null;
  });
  const [seated, setSeated] = useState<{ household: HouseholdDto; seats: number } | null>(null);
  const [regroup, setRegroup] = useState<
    | { kind: 'split'; household: HouseholdDto }
    | { kind: 'merge'; household: HouseholdDto; other?: HouseholdDto }
    | null
  >(null);
  const [exporting, setExporting] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const deletedList = useDeletedGuests(weddingId, deleted);

  const [first, second] = props.partners;
  // A stable pair keeps memoised rows from re-rendering.
  const partners = useMemo(() => [first, second] as const, [first, second]);
  const source = deleted ? deletedList.data?.households : list.households;
  const deferred = useDeferredValue(filters);
  const seatedEvents = useMemo(() => seatedEventIds(events), [events]);
  const households = useMemo(
    () => applyFilters(source ?? [], deferred, seatedEvents),
    [source, deferred, seatedEvents],
  );
  const seats = useMemo(
    () => list.households.some((h) => h.guests.some((g) => g.seats.length > 0)),
    [list.households],
  );
  // Typing outruns the filtered list: the jump into it waits until the list has caught up.
  const wantsList = useRef(false);
  const caughtUp = deferred === filters;
  const focusList = useCallback(() => {
    wantsList.current = false;
    document.querySelector<HTMLElement>('[data-nav][tabindex="0"]')?.focus();
  }, []);
  useEffect(() => {
    if (wantsList.current && caughtUp) focusList();
  }, [caughtUp, households, focusList]);
  // With a single event there are no tabs, and its figures are always in view.
  const summaryEvent =
    events.length === 1 ? events[0] : events.find((e) => e.id === filters.eventId);
  const summaryCounters = list.counters.find((c) => c.eventId === summaryEvent?.id);
  const columns = useMemo(
    () => ({
      events: deferred.eventId
        ? events.filter((e) => e.id === deferred.eventId)
        : events.length <= 4
          ? events
          : [],
      eventId: deferred.eventId,
      seats,
    }),
    [events, deferred.eventId, seats],
  );

  // The last order of rows that still had everything ticked: what left is looked up in it.
  const order = useRef<string[]>([]);
  useEffect(() => {
    const ids = households.map((h) => h.id);
    if ([...selected].every((id) => ids.includes(id))) order.current = ids;
  }, [households, selected]);
  const land = useCallback((ids: readonly string[], ...parts: string[]) => {
    // With no row left to go to, the search or the empty list's own button takes over.
    const other = () => searchRef.current ?? document.querySelector<HTMLElement>('main button');
    focusWhenClear(
      () => (ids.length ? rowTarget(ids, ...parts, '[data-nav="household"]') : other()),
      { fallback: () => other()?.focus() },
    );
  }, []);

  const open = setPanel;
  const close = () => {
    const id = panel?.id;
    open(null);
    // A panel opened from a row menu has no opener left to go back to.
    if (id) {
      focusWhenClear(() => rowTarget([id], '[aria-haspopup="menu"]', '[data-nav="household"]'), {
        onlyIfLost: true,
      });
    }
  };
  // The address names the open panel, so it survives a reload. The panel has its own history
  // entry (see SidePanel), which is why the address is written after it has mounted.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.delete('new');
    url.searchParams.delete('household');
    if (panel?.id) url.searchParams.set('household', panel.id);
    else if (panel) url.searchParams.set('new', '1');
    if (url.href !== window.location.href) {
      window.history.replaceState(window.history.state, '', url);
    }
  }, [panel]);

  const restore = useCallback(
    async (household: HouseholdDto) => {
      try {
        const restored = await api<HouseholdDto>(
          `${weddingPath(weddingId)}/households/${household.id}/restore`,
          { method: 'POST' },
        );
        store(restored);
        toast({ message: t('restored', { name: restored.name }) });
      } catch (error) {
        toast({ tone: 'error', message: errorText(error) });
      }
    },
    [weddingId, store, toast, t, errorText],
  );

  // Back from the deleted list the next row offers the same, so focus stays on that action.
  const restoreListed = useCallback(
    async (household: HouseholdDto) => {
      const next = nearest(order.current, [household.id], [household.id]);
      await restore(household);
      land(next, '[data-restore]');
    },
    [restore, land],
  );

  const removing = useRef(new Set<string>());
  const remove = useCallback(
    async (household: HouseholdDto, confirm: boolean) => {
      if (removing.current.has(household.id)) return;
      removing.current.add(household.id);
      // The row and the panel stay until the server agrees: it may ask for a confirmation,
      // and whatever had focus must still be there when that is answered with "cancel".
      try {
        await api(
          `${weddingPath(weddingId)}/households/${household.id}?confirm=${String(confirm)}`,
          { method: 'DELETE' },
        );
      } catch (error) {
        if (error instanceof ApiError && error.code === 'confirmation_required') {
          const count = (error.details as { seats?: number } | undefined)?.seats ?? 0;
          setSeated({ household, seats: count });
          return;
        }
        toast({ tone: 'error', message: errorText(error) });
        return;
      } finally {
        removing.current.delete(household.id);
      }
      const next = nearest(order.current, [household.id], [household.id]);
      const key = guestKeys.list(weddingId);
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<GuestListDto>(
        key,
        (data) =>
          data && { ...data, households: data.households.filter((h) => h.id !== household.id) },
      );
      open(null);
      setSelected((ids) => new Set([...ids].filter((id) => id !== household.id)));
      toast({
        message: t('deletedToast', { name: household.name }),
        action: {
          label: t('undo'),
          onClick: () => void restore(household).then(() => land([household.id])),
        },
      });
      land(next);
      void refresh();
    },
    [weddingId, client, open, toast, t, restore, refresh, errorText, land],
  );

  const toggle = useCallback(
    (id: string) =>
      setSelected((ids) => {
        const next = new Set(ids);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    [],
  );
  const toggleAll = () =>
    setSelected(
      households.every((h) => selected.has(h.id))
        ? new Set()
        : new Set(households.map((h) => h.id)),
    );
  const act = useCallback(
    (action: RowAction, household: HouseholdDto) => {
      if (action === 'delete') void remove(household, false);
      else open({ id: household.id, mode: action === 'edit' ? 'edit' : 'view' });
    },
    [remove, open],
  );

  // Back from a panel may land on an entry that still names it, after a reload for instance.
  useEffect(() => {
    const onPop = () => {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('household') && !url.searchParams.has('new')) return;
      url.searchParams.delete('household');
      url.searchParams.delete('new');
      window.history.replaceState(window.history.state, '', url);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // "/" reaches the search from anywhere on the page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || isTyping(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const selection = list.households.filter((h) => selected.has(h.id));
  const current = panel?.id ? list.households.find((h) => h.id === panel.id) : undefined;
  const stats = useMemo(() => {
    const guests = list.households.flatMap((h) => h.guests);
    return {
      children: guests.filter((g) => g.ageGroup !== 'adult').length,
      plusOnes: guests.filter((g) => g.isPlusOne).length,
    };
  }, [list.households]);
  const empty = list.households.length === 0 && !deleted;
  const narrowed = filters.search || filters.quick || Object.keys(filters.extra).length > 0;

  const importHref = `/app/w/${weddingId}/guests/import`;
  const add = (
    <Button variant="primary" icon={Plus} onClick={() => open({ id: null, mode: 'edit' })}>
      {t('add')}
    </Button>
  );

  return (
    <div className={selection.length > 0 ? 'max-md:pb-24' : undefined}>
      {empty ? null : (
        <PageHeader
          title={t('title')}
          description={
            <span className="tabular-nums">
              {[
                t('stats.guests', { count: list.totals.guests }),
                t('stats.households', { count: list.totals.households }),
                stats.children ? t('stats.children', { count: stats.children }) : null,
                stats.plusOnes ? t('stats.plusOnes', { count: stats.plusOnes }) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          }
          actions={
            <>
              <Button icon={Download} onClick={() => setExporting(true)}>
                {t('export.open')}
              </Button>
              {access.write ? (
                <>
                  <ButtonLink href={importHref} icon={Upload}>
                    {t('import.open')}
                  </ButtonLink>
                  {add}
                </>
              ) : null}
            </>
          }
        />
      )}
      {!access.write ? (
        <Notice className="mb-4">{t(props.archived ? 'archivedNotice' : 'readOnlyNotice')}</Notice>
      ) : null}

      {empty ? (
        <EmptyState
          level={1}
          ornament={<Sprig />}
          title={t('empty.title')}
          description={t(access.write ? 'empty.body' : 'empty.readOnly')}
          action={access.write ? add : null}
          alternative={
            access.write ? (
              <ButtonLink href={importHref} icon={Upload}>
                {t('import.open')}
              </ButtonLink>
            ) : null
          }
        />
      ) : (
        <>
          <EventTabs
            events={events}
            list={list}
            value={filters.eventId}
            onChange={(eventId) => setFilters((f) => ({ ...f, eventId }))}
          />
          {summaryEvent && summaryCounters ? (
            <EventSummary event={summaryEvent} counters={summaryCounters} />
          ) : null}
          <Toolbar
            list={list}
            events={events}
            filters={filters}
            onChange={setFilters}
            deleted={deleted}
            onDeleted={(next) => {
              setDeleted(next);
              setSelected(new Set());
              setFilters((f) => ({ ...f, quick: null }));
            }}
            partners={partners}
            seats={seats}
            seated={seatedEvents}
            searchRef={searchRef}
            onToList={() => {
              if (caughtUp) focusList();
              else wantsList.current = true;
            }}
          />
          {selection.length > 0 ? (
            <BulkBar
              weddingId={weddingId}
              households={selection}
              events={events}
              canDelete={access.delete}
              canSend={Boolean(access.invitation?.write)}
              onClear={(gone) => {
                const ticked = [...selected];
                setSelected(new Set());
                land(nearest(order.current, gone ?? ticked, gone), 'input[type="checkbox"]');
              }}
              onRestored={(ids) => land(ids, 'input[type="checkbox"]')}
              onSplit={
                access.write && selection.length === 1 && selection[0]!.guests.length > 1
                  ? () => setRegroup({ kind: 'split', household: selection[0]! })
                  : undefined
              }
              onMerge={
                access.write && access.delete && selection.length === 2
                  ? () =>
                      setRegroup({ kind: 'merge', household: selection[0]!, other: selection[1]! })
                  : undefined
              }
            />
          ) : null}
          <p role="status" className="sr-only">
            {narrowed ? t('found', { count: guestCount(households) }) : ''}
          </p>
          {households.length > 0 ? (
            <HouseholdList
              households={households}
              allEvents={events}
              columns={columns}
              selected={selected}
              canWrite={access.write}
              canDelete={access.delete}
              deleted={deleted}
              partners={partners}
              onToggle={toggle}
              onToggleAll={toggleAll}
              onAction={act}
              onRestore={restoreListed}
              eventLabel={label}
            />
          ) : (
            <EmptyState
              title={t(deleted && !narrowed ? 'noDeleted.title' : 'noMatch.title')}
              description={t(deleted && !narrowed ? 'noDeleted.body' : 'noMatch.body')}
              action={
                <Button
                  onClick={() => {
                    setDeleted(false);
                    setFilters({ ...NO_FILTERS, eventId: filters.eventId });
                  }}
                >
                  {t('noMatch.reset')}
                </Button>
              }
            />
          )}
        </>
      )}

      {panel && (panel.id === null || current) ? (
        <HouseholdPanel
          key={panel.id ?? 'new'}
          weddingId={weddingId}
          household={current}
          initialMode={panel.mode}
          events={events}
          timezone={props.timezone}
          defaultLocale={props.defaultLocale}
          locales={props.locales}
          partners={partners}
          groups={list.groups}
          access={access}
          onClose={close}
          onCreated={(created) => open({ id: created.id, mode: 'view' })}
          onDelete={(household) => void remove(household, false)}
          onSplit={(household) => setRegroup({ kind: 'split', household })}
          onMerge={(household) => setRegroup({ kind: 'merge', household })}
        />
      ) : null}

      {regroup?.kind === 'split' ? (
        <SplitDialog
          weddingId={weddingId}
          locales={props.locales}
          household={regroup.household}
          onClose={() => setRegroup(null)}
          onDone={({ original }) => {
            setRegroup(null);
            setSelected(new Set());
            store(original);
            if (!panel) land([original.id]);
            // A household of one can no longer be split, so the button that asked is gone.
            else {
              focusWhenClear(() => document.querySelector('[data-panel-edit]'), {
                onlyIfLost: true,
                behind: 1,
              });
            }
          }}
        />
      ) : regroup?.kind === 'merge' ? (
        <MergeDialog
          weddingId={weddingId}
          first={regroup.household}
          second={regroup.other}
          households={list.households}
          events={events}
          onClose={() => setRegroup(null)}
          onDone={(merged) => {
            setRegroup(null);
            setSelected(new Set());
            store(merged);
            // The panel may have shown the household that no longer exists.
            if (panel) open({ id: merged.id, mode: 'view' });
            else land([merged.id]);
          }}
        />
      ) : null}
      {exporting ? (
        <ExportDialog
          weddingId={weddingId}
          dietary={access.dietary !== null}
          onClose={() => setExporting(false)}
        />
      ) : null}

      <ConfirmDialog
        open={seated !== null}
        onOpenChange={(next) => !next && setSeated(null)}
        title={t('seatedTitle')}
        description={t('seatedBody', { seats: seated?.seats ?? 0 })}
        confirmLabel={t('actions.delete')}
        onConfirm={() => remove(seated!.household, true)}
      />
    </div>
  );
}
