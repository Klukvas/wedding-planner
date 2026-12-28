'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import {
  SEND_FILTERS,
  type SendBoardDto,
  type SendEmailResultDto,
  type SendFilter,
  type SendRowDto,
  type SkipReason,
} from '@wp/core/contracts/delivery';
import type { ReminderBoardDto } from '@wp/core/contracts/reminders';
import { Check, ListOrdered, Mail, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { CHANNELS } from '@/components/guests/model';
import { LoadingRows, QueryError } from '@/components/timeline/query-state';
import { SidePanel } from '@/components/wedding/side-panel';
import { Button, ButtonLink } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chips';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/inline-error';
import { SearchInput } from '@/components/ui/input';
import { Menu, MenuItem } from '@/components/ui/menu';
import { Meter } from '@/components/ui/meter';
import { PageHeader } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { useMediaQuery } from '@/components/ui/use-media-query';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { guestSnapshot } from '@/lib/query/day-plan';
import { useLiveFeed } from '@/lib/query/live';
import { useErrorText } from '@/lib/query/use-error-text';
import { InviteList } from './invite-list';
import {
  awaitsLetter,
  canEmail,
  chunk,
  matchesFilter,
  matchesSearch,
  sendQueue,
  skippedByReason,
  withOwnText,
  type Purpose,
  type Target,
} from './model';
import { NextMode } from './next-mode';
import { PendingPrompt } from './pending-prompt';
import { RemindCard, RemindList, Schedule } from './remind-view';
import { SendCard } from './send-card';
import { ShareTextDialog, type SiteTexts } from './share-text-dialog';
import { sendKeys, useChannels, useNativeShare } from './use-channels';

/** One request of the e-mail endpoint; its hourly limit counts requests, not letters. */
const EMAIL_CHUNK = 100;

interface Batch {
  purpose: Purpose;
  ids: string[];
  skipped: { householdId: string; reason: SkipReason }[];
}

export function SendScreen({
  weddingId,
  timezone,
  locales,
  canWrite,
  initialTab,
  initialBoard,
  initialReminders,
}: {
  weddingId: string;
  timezone: string;
  locales: readonly Locale[];
  canWrite: boolean;
  initialTab: Purpose;
  initialBoard: SendBoardDto;
  initialReminders: ReminderBoardDto;
}) {
  const t = useTranslations('send');
  const channelName = useTranslations('guests.channel');
  const errorText = useErrorText();
  const client = useQueryClient();
  const channels = useChannels(weddingId);
  const share = useNativeShare();
  const wide = useMediaQuery('(min-width: 1280px)');
  const base = `/weddings/${weddingId}`;

  const [tab, setTab] = useState<Purpose>(initialTab);
  const [filter, setFilter] = useState<SendFilter>('all');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [queue, setQueue] = useState<string[] | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [asking, setAsking] = useState<{ purpose: Purpose; ids: string[] } | null>(null);
  const [editing, setEditing] = useState<Locale | null>(null);

  const boardQuery = useQuery({
    queryKey: sendKeys.board(weddingId),
    queryFn: ({ signal }) => api<SendBoardDto>(`${base}/delivery?filter=all`, { signal }),
    ...guestSnapshot(client, weddingId, initialBoard),
    // Watches the letters leave.
    refetchInterval: (query) =>
      batch?.purpose === 'invitation' &&
      query.state.data?.households.some(
        (r) => r.emailStatus === 'queued' && batch.ids.includes(r.householdId),
      )
        ? 2000
        : false,
  });
  const reminderQuery = useQuery({
    queryKey: sendKeys.reminders(weddingId),
    queryFn: ({ signal }) => api<ReminderBoardDto>(`${base}/reminders`, { signal }),
    ...guestSnapshot(client, weddingId, initialReminders),
    // A family leaves the list only once its letter has gone.
    refetchInterval: (query) =>
      batch?.purpose === 'reminder' && awaitsLetter(query.state.data?.households ?? [], batch.ids)
        ? 2000
        : false,
  });
  const board = boardQuery.data;
  const reminders = reminderQuery.data;
  useLiveFeed(weddingId, () => void channels.refresh());
  // Own message texts live with the wedding site; without them there is nothing to edit.
  const siteQuery = useQuery({
    queryKey: sendKeys.site(weddingId),
    queryFn: ({ signal }) => api<SiteTexts>(`${base}/site`, { signal }),
    enabled: canWrite,
    retry: false,
  });
  const site = siteQuery.data?.content ? siteQuery.data : null;

  const rows = board?.households ?? [];
  // Families added since the last visit have no link yet; sharing needs one at the tap.
  const issuing = useRef(false);
  const missing = canWrite && rows.some((r) => r.linkStatus === 'none');
  const { refresh } = channels;
  useEffect(() => {
    if (!missing || issuing.current) return;
    issuing.current = true;
    api(`/weddings/${weddingId}/invite-links`, { method: 'POST' })
      .then(refresh)
      // Each family's card still offers to create its own link.
      .catch(() => undefined);
  }, [missing, weddingId, refresh]);

  const target = (row: SendRowDto): Target =>
    withOwnText(row, site?.content[row.locale]?.shareText);
  const visible = rows.filter((r) => matchesFilter(r, filter) && matchesSearch(r, search));
  const waiting = sendQueue(rows);
  const mailable = rows.filter((r) => !r.sentAt && canEmail(r));

  const reminderRows = (reminders?.households ?? []).filter((r) => matchesSearch(r, search));
  // With room for two columns a family is always on the right, by default the next one to
  // send; otherwise it opens over the list.
  const opened = rows.find((r) => r.householdId === openId);
  const nextUp = rows.find((r) => r.householdId === waiting[0]) ?? visible[0];
  const inviteRow = tab === 'invitation' ? (opened ?? (wide ? nextUp : undefined)) : undefined;
  const remindRow =
    tab === 'reminder'
      ? (reminders?.households.find((r) => r.householdId === openId) ??
        (wide ? reminderRows[0] : undefined))
      : undefined;
  const current = inviteRow ?? remindRow;

  const email = useMutation({
    meta: { silent: true },
    mutationFn: async ({ ids, purpose }: { ids: string[]; purpose: Purpose }) => {
      const total: Batch = { purpose, ids: [], skipped: [] };
      for (const part of chunk(ids, EMAIL_CHUNK)) {
        const result = await api<SendEmailResultDto>(`${base}/delivery/email`, {
          method: 'POST',
          body: { householdIds: part, purpose },
        });
        const skipped = new Set(result.skipped.map((s) => s.householdId));
        total.ids.push(...part.filter((id) => !skipped.has(id)));
        total.skipped.push(...result.skipped);
        setBatch({ ...total });
      }
      return total;
    },
    onMutate: () => setBatch(null),
    onSuccess: () => setChecked(new Set()),
    onSettled: () => void refresh(),
  });

  const sendEmail = (ids: string[], purpose: Purpose) => {
    if (ids.length === 1) email.mutate({ ids, purpose });
    else setAsking({ ids, purpose });
  };
  const quick = (row: SendRowDto) => {
    const ready = target(row);
    if (share && ready.links) void channels.open(ready, 'share', 'invitation');
    else setOpenId(row.householdId);
  };
  const check = (id: string, on: boolean) =>
    setChecked((ids) => {
      const next = new Set(ids);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const switchTab = (next: Purpose) => {
    setTab(next);
    setOpenId(null);
    setChecked(new Set());
    const url = new URL(window.location.href);
    if (next === 'reminder') url.searchParams.set('tab', 'remind');
    else url.searchParams.delete('tab');
    window.history.replaceState(window.history.state, '', url);
  };

  const done = batch
    ? batch.ids.filter((id) => rows.find((r) => r.householdId === id)?.emailStatus !== 'queued')
        .length
    : 0;
  // Every letter that leaves changes who is still to be reminded.
  useEffect(() => {
    if (done > 0) {
      void client.invalidateQueries({ queryKey: sendKeys.reminders(weddingId) });
    }
  }, [done, client, weddingId]);
  if (!board || !reminders) {
    const query = !board ? boardQuery : reminderQuery;
    return query.isError ? <QueryError query={query} /> : <LoadingRows />;
  }
  const unverified = email.error instanceof ApiError && email.error.code === 'email_not_verified';

  const card = inviteRow ? (
    <SendCard
      key={inviteRow.householdId}
      weddingId={weddingId}
      row={inviteRow}
      target={target(inviteRow)}
      timezone={timezone}
      canWrite={canWrite}
      channels={channels}
      prompting={!queue}
      onEmail={(id) => sendEmail([id], 'invitation')}
      emailing={email.isPending}
      onEditText={site ? () => setEditing(inviteRow.locale) : undefined}
    />
  ) : remindRow ? (
    <RemindCard
      key={remindRow.householdId}
      row={remindRow}
      canWrite={canWrite}
      channels={channels}
      onEmail={(ids) => sendEmail(ids, 'reminder')}
      emailing={email.isPending}
    />
  ) : null;
  // The open card carries the question itself; otherwise it sits above the tab bar.
  const promptInCard = current && channels.pending?.householdId === current.householdId;

  return (
    <div className="pb-24 md:pb-0">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          canWrite && tab === 'invitation' && waiting.length > 0 ? (
            <Button
              variant="primary"
              size="lg"
              icon={ListOrdered}
              className="max-md:w-full"
              onClick={() => setQueue(waiting)}
            >
              {t('next.start', { count: waiting.length })}
            </Button>
          ) : null
        }
      />
      <Schedule reminders={reminders} settingsHref={`/app/w/${weddingId}/settings/wedding`} />

      {rows.length === 0 ? (
        <EmptyState
          level={2}
          title={t('emptyTitle')}
          description={t('empty')}
          action={
            <ButtonLink href={`/app/w/${weddingId}/guests`} variant="primary">
              {t('toGuests')}
            </ButtonLink>
          }
        />
      ) : (
        <>
          <div className="mb-4 md:w-96">
            <Segmented<Purpose>
              label={t('tabs.label')}
              value={tab}
              onValueChange={switchTab}
              block
              options={[
                { value: 'invitation', label: t('tabs.invitation') },
                {
                  value: 'reminder',
                  label: t('tabs.reminder', { count: reminders.households.length }),
                },
              ]}
            />
          </div>

          {email.error ? (
            <Notice
              tone="danger"
              className="mb-4"
              action={
                unverified ? (
                  <ButtonLink size="xs" href={`/app/w/${weddingId}/settings/account`}>
                    {t('toAccount')}
                  </ButtonLink>
                ) : null
              }
            >
              {errorText(email.error)}
            </Notice>
          ) : null}
          {batch ? (
            <div role="status" className="mb-4 rounded-l border border-line-strong bg-surface p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium tabular-nums">
                    {batch.purpose === 'invitation'
                      ? t('batch.progress', { done, total: batch.ids.length })
                      : t('batch.queued', { count: batch.ids.length })}
                  </p>
                  {skippedByReason(batch.skipped).map(([reason, count]) => (
                    <p key={reason} className="text-small text-text-secondary">
                      {t(`skip.${reason}`)} · {count}
                    </p>
                  ))}
                </div>
                <IconButton
                  icon={X}
                  size="sm"
                  label={t('batch.dismiss')}
                  onClick={() => setBatch(null)}
                />
              </div>
              {batch.purpose === 'invitation' && batch.ids.length > 0 ? (
                <Meter yes={done} total={batch.ids.length} className="mt-2" />
              ) : null}
            </div>
          ) : null}

          <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="min-w-0">
              {tab === 'invitation' ? (
                <>
                  <div className="mb-4">
                    <p className="mb-1.5 text-small text-text-secondary tabular-nums">
                      {t('progress', { sent: board.counts.sent, total: board.counts.all })}
                    </p>
                    <Meter yes={board.counts.sent} total={board.counts.all} />
                  </div>
                  <ChipGroup label={t('filters.label')} className="mb-3">
                    {SEND_FILTERS.map((value) => (
                      <Chip
                        key={value}
                        active={filter === value}
                        count={board.counts[value]}
                        onClick={() => setFilter(value)}
                      >
                        {t(`filters.${value}`)}
                      </Chip>
                    ))}
                  </ChipGroup>
                </>
              ) : null}
              {rows.length > 8 ? (
                <SearchInput
                  value={search}
                  onValueChange={setSearch}
                  aria-label={t('search')}
                  placeholder={t('search')}
                  className="mb-3"
                />
              ) : null}

              {tab === 'invitation' ? (
                <>
                  {canWrite && mailable.length > 1 && checked.size === 0 ? (
                    <Button
                      icon={Mail}
                      className="mb-3 max-md:w-full"
                      loading={email.isPending}
                      onClick={() =>
                        sendEmail(
                          mailable.map((r) => r.householdId),
                          'invitation',
                        )
                      }
                    >
                      {t('emailAll', { count: mailable.length })}
                    </Button>
                  ) : null}
                  {checked.size > 0 ? (
                    <div
                      role="region"
                      aria-label={t('bulk.label')}
                      className="fixed inset-x-2 bottom-[calc(var(--tabbar-height)+8px+env(safe-area-inset-bottom))] z-20 flex flex-wrap items-center gap-2 rounded-l border border-line-strong bg-accent-soft p-2 shadow-lift md:sticky md:inset-x-auto md:top-2 md:bottom-auto md:mb-3 md:px-3 md:shadow-none"
                    >
                      <IconButton
                        icon={X}
                        size="sm"
                        label={t('bulk.clear')}
                        onClick={() => setChecked(new Set())}
                      />
                      <span className="mr-auto text-small tabular-nums" aria-live="polite">
                        {t('bulk.selected', { count: checked.size })}
                      </span>
                      <Menu
                        align="end"
                        trigger={
                          <Button size="sm" icon={Check} loading={channels.mark.isPending}>
                            {t('bulk.mark')}
                          </Button>
                        }
                      >
                        {CHANNELS.map((channel) => (
                          <MenuItem
                            key={channel}
                            onSelect={() =>
                              channels.mark.mutate(
                                {
                                  householdIds: [...checked],
                                  channel,
                                  purpose: 'invitation',
                                },
                                { onSuccess: () => setChecked(new Set()) },
                              )
                            }
                          >
                            {channelName(channel)}
                          </MenuItem>
                        ))}
                      </Menu>
                      <Button
                        size="sm"
                        icon={Mail}
                        loading={email.isPending}
                        onClick={() => sendEmail([...checked], 'invitation')}
                      >
                        {t('bulk.email')}
                      </Button>
                    </div>
                  ) : null}
                  {visible.length > 0 ? (
                    <InviteList
                      rows={visible}
                      timezone={timezone}
                      selectedId={current?.householdId ?? null}
                      checked={checked}
                      canWrite={canWrite}
                      onCheck={check}
                      onOpen={setOpenId}
                      onQuick={quick}
                    />
                  ) : (
                    <p className="border-t border-line-strong py-8 text-center text-text-muted">
                      {t('noMatch')}
                    </p>
                  )}
                </>
              ) : (
                <RemindList
                  reminders={reminders}
                  rows={reminderRows}
                  timezone={timezone}
                  selectedId={current?.householdId ?? null}
                  canWrite={canWrite}
                  onOpen={setOpenId}
                  onQuick={(row) => {
                    if (share && row.links) void channels.open(row, 'share', 'reminder');
                    else setOpenId(row.householdId);
                  }}
                  onEmailAll={(ids) => sendEmail(ids, 'reminder')}
                  sendHref={`/app/w/${weddingId}/send`}
                />
              )}
            </div>

            {wide && card && current ? (
              <aside
                aria-label={current.name}
                className="sticky top-6 max-h-[calc(100dvh-48px)] overflow-y-auto rounded-l border border-line-strong bg-surface p-5"
              >
                <h2 className="mb-2 font-display text-display-m text-balance wrap-anywhere">
                  {current.name}
                </h2>
                {card}
              </aside>
            ) : null}
          </div>
        </>
      )}

      {!wide && openId && card && current ? (
        <SidePanel open onClose={() => setOpenId(null)} title={current.name}>
          {card}
        </SidePanel>
      ) : null}
      {queue ? (
        <NextMode
          queue={queue}
          rows={rows}
          target={target}
          channels={channels}
          onClose={() => setQueue(null)}
        />
      ) : null}
      {!queue && !promptInCard && !(openId && !wide) ? (
        <PendingPrompt
          channels={channels}
          className="fixed inset-x-2 bottom-[calc(var(--tabbar-height)+8px+env(safe-area-inset-bottom))] z-30 shadow-lift md:inset-x-auto md:right-6 md:bottom-6 md:w-96"
        />
      ) : null}
      {editing && site ? (
        <ShareTextDialog
          weddingId={weddingId}
          site={site}
          locales={locales}
          initialLocale={editing}
          onSaved={() =>
            client.invalidateQueries({ queryKey: sendKeys.site(weddingId), exact: true })
          }
          onClose={() => setEditing(null)}
        />
      ) : null}
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={t('confirmEmail.title', { count: asking?.ids.length ?? 0 })}
        description={t(
          asking?.purpose === 'reminder' ? 'confirmEmail.reminder' : 'confirmEmail.invitation',
        )}
        confirmLabel={t('confirmEmail.confirm')}
        tone="primary"
        onConfirm={() => {
          // The page shows the progress; the dialog has nothing left to wait for.
          if (asking) email.mutate(asking);
        }}
      />
    </div>
  );
}
