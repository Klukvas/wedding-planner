'use client';

import { useQuery } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventListDto } from '@wp/core/contracts/events';
import type { StudioDashboardDto } from '@wp/core/contracts/studio';
import { useLocale, useTranslations } from 'next-intl';
import { Field } from '@/components/ui/field';
import { Notice } from '@/components/ui/inline-error';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useEffect } from 'react';
import { api } from '@/lib/api/client';
import { longDate } from '@/lib/format';
import { useProblemText } from '@/components/access/problem-text';

export interface Target {
  weddingId: string;
  eventId: string;
}

/** Which event of which wedding a hall comes from or goes to. */
export function WeddingPicker({
  studioId,
  value,
  onChange,
  missing,
}: {
  studioId: string;
  value: Target;
  onChange: (value: Target) => void;
  missing?: boolean;
}) {
  const t = useTranslations('studio.picker');
  const events = useTranslations('events.kind');
  const locale = useLocale() as Locale;
  const problem = useProblemText();

  const weddings = useQuery({
    queryKey: ['studio', studioId, 'picker'],
    queryFn: ({ signal }) =>
      api<StudioDashboardDto>(`/studios/${studioId}/weddings?pageSize=100&status=current`, {
        signal,
      }),
  });
  const list = useQuery({
    queryKey: ['wedding', value.weddingId, 'events'],
    queryFn: ({ signal }) => api<EventListDto>(`/weddings/${value.weddingId}/events`, { signal }),
    enabled: value.weddingId !== '',
  });

  // The banquet is the hall people mean; any other event can still be picked.
  const items = list.data?.events ?? [];
  const fallback = (items.find((e) => e.kind === 'banquet') ?? items[0])?.id ?? '';
  const eventId = value.eventId || fallback;
  useEffect(() => {
    if (!value.eventId && fallback) onChange({ weddingId: value.weddingId, eventId: fallback });
  }, [value.weddingId, value.eventId, fallback, onChange]);

  const failure = weddings.error ?? list.error;
  if (failure) return <Notice tone="danger">{problem(failure)}</Notice>;
  if (!weddings.data) return <Skeleton className="h-11 w-full" />;
  if (weddings.data.items.length === 0) return <Notice>{t('none')}</Notice>;

  return (
    <div className="grid gap-3">
      <Field label={t('wedding')} error={missing && !value.weddingId ? t('weddingMissing') : null}>
        <Select
          value={value.weddingId}
          placeholder={t('choose')}
          onValueChange={(weddingId) => onChange({ weddingId, eventId: '' })}
          options={weddings.data.items.map((row) => ({
            value: row.id,
            label: `${row.partner1Name} & ${row.partner2Name}, ${longDate(row.date, locale)}`,
          }))}
        />
      </Field>
      {value.weddingId && items.length > 1 ? (
        <Field label={t('event')}>
          <Select
            value={eventId}
            onValueChange={(next) => onChange({ ...value, eventId: next })}
            options={items.map((event) => ({
              value: event.id,
              label: event.title?.[locale] || events(event.kind),
            }))}
          />
        </Field>
      ) : null}
      {value.weddingId && list.data && items.length === 0 ? <Notice>{t('noEvents')}</Notice> : null}
    </div>
  );
}
