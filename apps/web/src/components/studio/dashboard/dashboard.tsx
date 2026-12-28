'use client';

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HallDto } from '@wp/core/contracts/halls';
import type { ArchiveWeddingsDto, StudioWeddingRow } from '@wp/core/contracts/studio';
import { Archive, ArchiveRestore, Download, Plus } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSalesNotice } from '@/components/billing/sales-notice';
import { StudioPlanLink } from '@/components/billing/studio-plan-link';
import { useProblemText } from '@/components/access/problem-text';
import { Button, ButtonLink, TextLink } from '@/components/ui/button';
import { Chip } from '@/components/ui/chips';
import { cx } from '@/components/ui/cx';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/inline-error';
import { SearchInput } from '@/components/ui/input';
import { PageHeader, SectionHeading } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { SelectionBar } from '@/components/ui/table';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { HallThumbnail } from '../halls/thumbnail';
import { AttentionList } from './attention';
import { DuplicateDialog, InviteCoupleDialog } from './dialogs';
import {
  DEFAULT_FILTERS,
  listPath,
  parseFilters,
  queryOf,
  SORTS,
  type Filters,
  type Listing,
  type Sort,
} from './model';
import { WeddingCards, WeddingTable } from './wedding-list';

const SEARCH_DELAY = 250;

/** Saved through a blob, so that a refusal shows as a message instead of a downloaded error. */
async function download(url: string, name: string) {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error('export_failed');
  const href = URL.createObjectURL(await response.blob());
  const link = Object.assign(document.createElement('a'), { href, download: name });
  link.click();
  URL.revokeObjectURL(href);
}

export function Dashboard({
  studioId,
  active,
  blocked,
  initialFilters,
  initial,
  halls,
}: {
  studioId: string;
  /** The caller may make changes: an active subscription and a place in the team. */
  active: boolean;
  /** Why a new wedding cannot be made now. */
  blocked: 'held' | 'lapsed' | 'seat' | 'limit' | null;
  initialFilters: Filters;
  initial: Listing;
  halls: readonly HallDto[];
}) {
  const t = useTranslations('studio.dashboard');
  const notice = useSalesNotice();
  const hallText = useTranslations('studio.halls');
  const router = useRouter();
  const client = useQueryClient();
  const toast = useToast();
  const problem = useProblemText();
  // The address, not the server's props: after "back" the props may be those of the first visit.
  const params = useSearchParams();
  const [filters, setFilters] = useState(() => parseFilters(Object.fromEntries(params)));
  const [search, setSearch] = useState(filters.q);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [inviting, setInviting] = useState<StudioWeddingRow | null>(null);
  const [copying, setCopying] = useState<StudioWeddingRow | null>(null);
  const [exporting, setExporting] = useState(false);
  const searchBox = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const initialKey = useMemo(() => queryOf(initialFilters), [initialFilters]);

  const list = useQuery({
    queryKey: ['studio', studioId, 'weddings', queryOf(filters)],
    queryFn: ({ signal }) => api<Listing>(listPath(studioId, filters), { signal }),
    initialData: queryOf(filters) === initialKey ? initial : undefined,
    placeholderData: keepPreviousData,
  });
  const data = list.data ?? initial;

  const change = useCallback((patch: Partial<Filters>) => {
    setFilters((current) => ({ ...current, page: 1, ...patch }));
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    url.search = queryOf(filters);
    window.history.replaceState(null, '', url);
  }, [filters]);

  useEffect(() => {
    if (search === filters.q) return;
    const timer = setTimeout(() => change({ q: search }), SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [search, filters.q, change]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const typing = target.closest(
        'input:not([type="checkbox"]), textarea, select, [role="dialog"]',
      );
      if (event.key !== '/' || typing || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      searchBox.current?.querySelector('input')?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const select = useCallback((ids: readonly string[], on: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const exportRows = async (ids?: readonly string[]) => {
    const params = new URLSearchParams(queryOf(filters));
    params.delete('page');
    if (ids) params.set('ids', ids.join(','));
    setExporting(true);
    try {
      await download(`/api/v1/studios/${studioId}/weddings/export?${params}`, 'weddings.csv');
    } catch {
      toast({ tone: 'error', message: problem(null) });
    } finally {
      setExporting(false);
    }
  };
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['studio', studioId, 'weddings'] });
  };
  const setArchived = async (ids: readonly string[], archived: boolean) => {
    try {
      const { changed } = await api<ArchiveWeddingsDto>(`/studios/${studioId}/weddings/archive`, {
        method: 'POST',
        body: { ids, archived },
      });
      setSelected(new Set());
      const left = ids.length - changed;
      toast({
        id: 'wedding-archive',
        message: archived
          ? t('putAway', { count: changed })
          : left > 0
            ? t('restoredSome', { count: changed, left })
            : t('restored', { count: changed }),
        action:
          archived && changed > 0
            ? { label: t('undo'), onClick: () => void setArchived(ids, false) }
            : undefined,
      });
      refresh();
      // The rows and the bar that had focus are about to leave the list.
      tabs.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    } catch (error) {
      toast({ tone: 'error', message: problem(error) });
    }
  };
  const sort = (next: Sort) =>
    change({
      sort: next,
      // Numbers are worth seeing from the worst end first.
      dir:
        filters.sort === next
          ? filters.dir === 'asc'
            ? 'desc'
            : 'asc'
          : next === 'unseated' || next === 'not_sent'
            ? 'desc'
            : 'asc',
    });

  const current = data.counts.all - data.counts.archived;
  const filtered = Boolean(filters.q) || filters.attention;
  const actions = {
    rows: data.items,
    selected,
    onSelect: select,
    onInvite: setInviting,
    onDuplicate: active && !blocked ? setCopying : undefined,
    onArchive: active
      ? (row: StudioWeddingRow, archived: boolean) => void setArchived([row.id], archived)
      : undefined,
    onExport: (ids: readonly string[]) => void exportRows(ids),
  };
  const create = blocked ? null : (
    <ButtonLink href="/studio/weddings/new" variant="primary" icon={Plus}>
      {t('create')}
    </ButtonLink>
  );
  const pages = Math.ceil(data.total / data.pageSize);

  // A tab left open by somebody who has since been taken off the team.
  if (list.error instanceof ApiError && list.error.code === 'not_found') {
    return (
      <EmptyState
        level={1}
        title={t('removedTitle')}
        description={t('removedBody')}
        action={
          <Button
            variant="primary"
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load drops cached studio data
            onClick={() => window.location.assign('/app')}
          >
            {t('removedAction')}
          </Button>
        }
      />
    );
  }

  return (
    <>
      <PageHeader
        title={t('title')}
        description={data.counts.all > 0 ? t('summary', { count: current }) : undefined}
        actions={
          data.counts.all > 0 ? (
            <>
              <div ref={searchBox} className="w-full md:w-64">
                <SearchInput
                  aria-label={t('search')}
                  placeholder={t('search')}
                  aria-keyshortcuts="/"
                  value={search}
                  onValueChange={setSearch}
                />
              </div>
              {create}
            </>
          ) : undefined
        }
      />
      {active && data.counts.read_only > 0 ? (
        <Notice tone="warn" className="mb-4" action={<StudioPlanLink from="weddings" />}>
          {t(notice ? 'overLimitClosed' : 'overLimit', { count: data.counts.read_only })}
        </Notice>
      ) : blocked === 'limit' ? (
        <Notice className="mb-4" action={<StudioPlanLink from="weddings" />}>
          {t('limit')}
        </Notice>
      ) : null}

      {data.counts.all === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          description={t(
            notice && (blocked === 'held' || blocked === 'lapsed')
              ? 'emptyClosed'
              : blocked === 'held'
                ? 'emptyHeld'
                : blocked === 'lapsed'
                  ? 'emptyLapsed'
                  : blocked === 'seat'
                    ? 'emptySeat'
                    : 'emptyBody',
          )}
          action={create}
          alternative={<TextLink href="/studio/halls">{t('emptyHalls')}</TextLink>}
        />
      ) : (
        <Tabs
          value={filters.status}
          onValueChange={(status) => {
            setSelected(new Set());
            change({ status: status as Filters['status'] });
          }}
        >
          <TabList ref={tabs} aria-label={t('views')}>
            <Tab value="current" count={current}>
              {t('current')}
            </Tab>
            <Tab value="archived" count={data.counts.archived}>
              {t('archived')}
            </Tab>
          </TabList>
          <TabPanel value={filters.status} className="pt-3 outline-none">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Chip
                active={filters.attention}
                count={data.attention.length}
                disabled={!filters.attention && data.attention.length === 0}
                onClick={() => change({ attention: !filters.attention })}
              >
                {t('attention')}
              </Chip>
              <Select
                aria-label={t('sortBy')}
                className="w-40 md:hidden"
                value={filters.sort}
                options={SORTS.map((value) => ({ value, label: t(`sort.${value}`) }))}
                onValueChange={(value) => sort(value as Sort)}
              />
              <Button
                size="sm"
                variant="quiet"
                icon={Download}
                className="ml-auto"
                loading={exporting}
                disabled={data.total === 0}
                onClick={() => void exportRows()}
              >
                {t('export')}
              </Button>
            </div>

            {selected.size > 0 ? (
              <SelectionBar count={t('selected', { count: selected.size })}>
                <Button size="sm" onClick={() => void exportRows([...selected])}>
                  {t('exportSelected')}
                </Button>
                {active ? (
                  <Button
                    size="sm"
                    icon={filters.status === 'archived' ? ArchiveRestore : Archive}
                    onClick={() => void setArchived([...selected], filters.status !== 'archived')}
                  >
                    {t(filters.status === 'archived' ? 'restoreSelected' : 'archiveSelected')}
                  </Button>
                ) : null}
                <Button size="sm" variant="quiet" onClick={() => setSelected(new Set())}>
                  {t('clearSelection')}
                </Button>
              </SelectionBar>
            ) : null}

            {list.isError ? (
              <Notice
                tone="danger"
                role="alert"
                className="mb-3"
                action={
                  <Button size="xs" onClick={() => void list.refetch()}>
                    {t('retry')}
                  </Button>
                }
              >
                {problem(list.error)}
              </Notice>
            ) : null}

            <div
              aria-busy={list.isPlaceholderData || undefined}
              className={cx(
                'transition-opacity duration-(--duration-standard)',
                list.isPlaceholderData && 'opacity-60',
              )}
            >
              {data.items.length === 0 ? (
                <EmptyState
                  title={t(filtered ? 'noMatchTitle' : 'noneTitle')}
                  description={t(filtered ? 'noMatchBody' : 'noneBody')}
                  action={
                    filtered ? (
                      <Button
                        onClick={() => {
                          setSearch('');
                          change({ ...DEFAULT_FILTERS, status: filters.status });
                        }}
                      >
                        {t('reset')}
                      </Button>
                    ) : null
                  }
                />
              ) : (
                <>
                  <div className="max-md:hidden">
                    <WeddingTable {...actions} filters={filters} onSort={sort} />
                  </div>
                  <div className="md:hidden">
                    <WeddingCards {...actions} />
                  </div>
                </>
              )}
            </div>

            {pages > 1 ? (
              <nav
                aria-label={t('pages')}
                className="mt-3 flex items-center justify-end gap-3 text-small text-text-muted"
              >
                <span className="tabular-nums">{t('pageOf', { page: data.page, pages })}</span>
                <Button
                  size="sm"
                  disabled={filters.page <= 1}
                  onClick={() => change({ page: filters.page - 1 })}
                >
                  {t('previous')}
                </Button>
                <Button
                  size="sm"
                  disabled={filters.page >= pages}
                  onClick={() => change({ page: filters.page + 1 })}
                >
                  {t('next')}
                </Button>
              </nav>
            ) : null}
          </TabPanel>
        </Tabs>
      )}

      {data.counts.all > 0 ? (
        <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-12">
          <section aria-labelledby="halls">
            <SectionHeading
              id="halls"
              title={hallText('title')}
              aside={<TextLink href="/studio/halls">{hallText('all')}</TextLink>}
            />
            {halls.length === 0 ? (
              <p className="border-t border-line pt-3 text-text-muted">{hallText('emptyBody')}</p>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-6">
                {halls.map((hall) => (
                  <li key={hall.id} className="min-w-0">
                    <div className="h-46 border border-line bg-surface p-2">
                      <HallThumbnail {...hall} label={hallText('planOf', { name: hall.name })} />
                    </div>
                    <p className="mt-2 font-medium wrap-anywhere">{hall.name}</p>
                    <p className="text-caption text-text-muted tabular-nums">
                      {hallText('counts', { tables: hall.tables, seats: hall.seats })}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <AttentionList rows={data.attention} />
        </div>
      ) : null}

      <InviteCoupleDialog wedding={inviting} onClose={() => setInviting(null)} onDone={refresh} />
      <DuplicateDialog
        studioId={studioId}
        wedding={copying}
        onClose={() => setCopying(null)}
        onDone={() => {
          toast({ message: t('duplicated') });
          setCopying(null);
          refresh();
          router.refresh();
        }}
      />
    </>
  );
}
