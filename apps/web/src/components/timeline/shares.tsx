'use client';

import type { Locale } from '@wp/config/locales';
import type { TimelineShareDto } from '@wp/core/contracts/timeline';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Link2Off } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button, buttonClass } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { SectionHeading } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';

const ALL = 'all';

export function Shares({
  weddingId,
  events,
  initial,
  canCreate,
  canRevoke,
}: {
  weddingId: string;
  events: { id: string; name: string }[];
  initial: TimelineShareDto[];
  canCreate: boolean;
  /** Taking a link away never needs the plan that made it. */
  canRevoke: boolean;
}) {
  const t = useTranslations('timeline.shares');
  const locale = useLocale() as Locale;
  const errorText = useErrorText();
  const toast = useToast();
  const client = useQueryClient();
  const queryKey = ['timeline-shares', weddingId];
  const path = `/weddings/${weddingId}/timeline/shares`;
  const { data: shares } = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<TimelineShareDto[]>(path, { signal }),
    initialData: initial,
  });
  const [label, setLabel] = useState('');
  const [eventId, setEventId] = useState(ALL);
  const [tried, setTried] = useState(false);
  const [revoking, setRevoking] = useState<TimelineShareDto | null>(null);

  const create = useMutation({
    // Offline, fail and say so: a paused save only spins.
    networkMode: 'always',
    mutationFn: () =>
      api<TimelineShareDto>(path, {
        method: 'POST',
        body: { label: label.trim(), eventId: eventId === ALL ? null : eventId },
      }),
    meta: { silent: true },
    onSuccess: () => {
      setLabel('');
      setTried(false);
      return client.invalidateQueries({ queryKey });
    },
  });
  const revoke = useMutation({
    networkMode: 'always',
    mutationFn: (share: TimelineShareDto) => api(`${path}/${share.id}`, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (label.trim() && !create.isPending) create.mutate();
  };
  const copy = async (url: string) => {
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

      {canCreate ? (
        <form noValidate onSubmit={submit} className="mb-4 grid grid-cols-1 gap-3">
          <Field
            label={t('label')}
            hint={t('labelHint')}
            error={tried && !label.trim() ? t('labelMissing') : undefined}
          >
            <Input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Field label={t('event')}>
            <Select
              value={eventId}
              onValueChange={setEventId}
              options={[
                { value: ALL, label: t('allEvents') },
                ...events.map((e) => ({ value: e.id, label: e.name })),
              ]}
            />
          </Field>
          {create.error ? <InlineError>{errorText(create.error)}</InlineError> : null}
          <Button type="submit" loading={create.isPending} className="justify-self-start">
            {t('create')}
          </Button>
        </form>
      ) : null}

      {shares.length === 0 ? (
        <p className="text-small text-text-muted">{t('empty')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {shares.map((share) => (
            <li key={share.id} className="grid grid-cols-1 gap-1.5 py-3">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 font-medium break-words">{share.label}</span>
                <span className="text-caption text-text-muted" suppressHydrationWarning>
                  {eventName(share.eventId)} · {created(share.createdAt)}
                </span>
              </p>
              {share.revokedAt ? (
                <p>
                  <Badge>{t('revoked')}</Badge>
                </p>
              ) : share.url ? (
                <div className="flex items-center gap-1">
                  <Input
                    readOnly
                    value={share.url}
                    aria-label={t('link', { name: share.label })}
                    className="mr-auto"
                    onFocus={(e) => e.target.select()}
                  />
                  <IconButton
                    icon={Copy}
                    label={t('copy', { name: share.label })}
                    onClick={() => void copy(share.url!)}
                  />
                  <a
                    href={share.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t('open', { name: share.label })}
                    className={`${buttonClass({ variant: 'quiet', size: 'sm' })} size-9 !px-0 max-md:size-11`}
                  >
                    <ExternalLink size={18} aria-hidden="true" />
                  </a>
                  {canRevoke ? (
                    <IconButton
                      icon={Link2Off}
                      label={t('revokeName', { name: share.label })}
                      onClick={() => setRevoking(share)}
                    />
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t('revokeTitle')}
        description={t('revokeBody', { name: revoking?.label ?? '' })}
        confirmLabel={t('revokeConfirm')}
        onConfirm={() => revoke.mutateAsync(revoking!)}
      />
    </section>
  );
}
