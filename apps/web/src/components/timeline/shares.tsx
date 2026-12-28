'use client';

import type { Locale } from '@wp/config/locales';
import type { TimelineShareDto } from '@wp/core/contracts/timeline';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Link2Off } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button, buttonClass } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { SectionHeading } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import type { ShareSettings } from '@/i18n/timeline-messages';
import { rememberShare, dayPlanWrite, forgetShareUrl, refreshDayPlan } from '@/lib/query/day-plan';
import type { ContactEvent } from './contact-model';
import { ShareDialog } from './share-dialog';
import { closingDate, currentShare } from './share-model';
import { LoadingRows, QueryError, type useShares } from './query-state';

export function Shares({
  weddingId,
  events,
  sharing,
  canCreate: paidWriter,
  hasEvents,
  query,
}: {
  weddingId: string;
  events: ContactEvent[];
  sharing: ShareSettings;
  canCreate: boolean;
  hasEvents: boolean;
  query: ReturnType<typeof useShares>;
}) {
  const t = useTranslations('timeline.shares');
  const roles = useTranslations('timeline.contacts.roles');
  const locale = useLocale() as Locale;
  const toast = useToast();
  const client = useQueryClient();
  const path = `/weddings/${weddingId}/timeline/shares`;
  const [createdId, setCreatedId] = useState<string | null>(null);
  const shares = query.data?.map((share) => currentShare(share));
  const canCreate = hasEvents && paidWriter && shares?.every((share) => share.access === 'write');
  const nextExpiry = Math.min(
    ...(shares ?? []).flatMap((share) =>
      share.status === 'active' && share.expiresAt ? [Date.parse(share.expiresAt)] : [],
    ),
  );
  const [, tick] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    // A far-off date can exceed the browser's maximum timeout.
    const timer = setTimeout(
      () => tick((n) => n + 1),
      Math.min(2_147_483_647, nextExpiry - Date.now()),
    );
    return () => clearTimeout(timer);
  });
  const [creating, setCreating] = useState(false);
  const [eventRemoved, setEventRemoved] = useState(false);
  const [revokingId, setRevoking] = useState<string | null>(null);
  const revoking = shares?.find(
    (share) =>
      share.id === revokingId &&
      !share.revocationUnknown &&
      !share.revokedAt &&
      share.access !== 'read',
  );

  const revoke = useMutation({
    mutationKey: ['timeline-shares', weddingId],
    mutationFn: (id: string) =>
      dayPlanWrite(client, weddingId, `${path}/${id}`, { method: 'DELETE' }, { shareId: id }),
    onSuccess: (_, id) => {
      forgetShareUrl(client, weddingId, id);
      setRevoking(null);
      return refreshDayPlan(client, weddingId);
    },
  });

  if (creating && !canCreate) {
    setCreating(false);
    setEventRemoved(!hasEvents);
  }
  if (hasEvents && eventRemoved) setEventRemoved(false);
  if (revokingId && !revoking) setRevoking(null);
  if (query.data === null) return <QueryError query={query} />;
  const copy = async (share: TimelineShareDto) => {
    const { url } = currentShare(share);
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast({ id: 'share-copied', message: t('copied') });
    } catch {
      toast({ id: 'share-copied', tone: 'error', message: t('copyFailed') });
    }
  };
  const eventName = (id: string | null) =>
    id === null ? t('allEvents') : (events.find((e) => e.id === id)?.name ?? '');
  const created = (iso: string) =>
    new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(iso));

  return (
    <section aria-labelledby="timeline-shares" className="min-w-0">
      <SectionHeading id="timeline-shares" title={t('title')} />
      <p className="mb-4 text-small text-text-muted">{t('description')}</p>

      {eventRemoved ? (
        <Notice role="alert" tone="warn">
          {t('lastEventRemoved')}
        </Notice>
      ) : null}
      {canCreate ? (
        <Button className="mb-4 min-h-11" onClick={() => setCreating(true)}>
          {t('new')}
        </Button>
      ) : null}
      {creating && canCreate ? (
        <ShareDialog
          weddingId={weddingId}
          events={events}
          sharing={sharing}
          onCreated={(link) => {
            rememberShare(client, weddingId, link);
            setCreatedId(link.id);
            setCreating(false);
            void refreshDayPlan(client, weddingId);
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}

      {query.isError ? <QueryError query={query} /> : null}
      {!shares ? (
        query.isPending ? (
          <LoadingRows />
        ) : null
      ) : shares.length === 0 ? (
        <p className="text-small text-text-muted">{t('empty')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {shares.map((share) => (
            <li key={share.id} className="grid grid-cols-1 gap-1.5 py-3 wrap-anywhere">
              {share.revocationUnknown ? (
                <Notice role="alert" tone="warn">
                  {t('revocationUnknown')}
                </Notice>
              ) : share.id === createdId && share.url ? (
                <p role="status" className="text-small font-medium">
                  {t('justCreated')}
                </p>
              ) : null}
              <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 font-medium break-words">{share.label}</span>
                {share.revocationUnknown ? null : share.role ? (
                  <Badge tone={share.status === 'active' ? 'ok' : 'neutral'}>
                    {t(share.status)}
                  </Badge>
                ) : (
                  <span className="text-caption text-text-muted" suppressHydrationWarning>
                    {eventName(share.eventId)} · {created(share.createdAt)}
                  </span>
                )}
              </p>
              {share.role ? (
                <div className="text-small text-text-secondary tabular-nums">
                  <p>
                    {roles(share.role)} · {eventName(share.eventId)} ·{' '}
                    {t('count', { count: share.contactCount })}
                  </p>
                  {share.expiresAt ? (
                    <p>
                      {t('closing', {
                        date: closingDate(share, locale),
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {share.revocationUnknown ? null : share.revokedAt ? (
                share.role ? null : (
                  <p>
                    <Badge>{t('revoked')}</Badge>
                  </p>
                )
              ) : (
                <div className="flex items-center gap-1">
                  {share.url ? (
                    <>
                      <Input
                        readOnly
                        value={share.url}
                        aria-label={t('link', { name: share.label })}
                        className="mr-auto"
                        onFocus={(e) => e.target.select()}
                      />
                      <IconButton
                        icon={Copy}
                        className="min-h-11 min-w-11"
                        label={t('copy', { name: share.label })}
                        onClick={() => void copy(share)}
                      />
                      <a
                        href={share.url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={t('open', { name: share.label })}
                        className={`${buttonClass({ variant: 'quiet', size: 'sm' })} size-11 min-h-11 !px-0`}
                      >
                        <ExternalLink size={18} aria-hidden="true" />
                      </a>
                    </>
                  ) : null}
                  {share.access !== 'read' ? (
                    <IconButton
                      icon={Link2Off}
                      className="min-h-11 min-w-11"
                      label={t('revokeName', { name: share.label })}
                      onClick={() => setRevoking(share.id)}
                    />
                  ) : null}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={Boolean(revoking)}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t('revokeTitle')}
        description={t('revokeBody', { name: revoking?.label ?? '' })}
        confirmLabel={t('revokeConfirm')}
        onConfirm={() => revoke.mutateAsync(revoking!.id)}
      />
    </section>
  );
}
