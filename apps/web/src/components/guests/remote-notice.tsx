'use client';

import type { EventDto } from '@wp/core/contracts/events';
import { useTranslations } from 'next-intl';
import { Notice } from '@/components/ui/inline-error';
import type { RemoteChange } from './draft';
import { useEventLabel } from './toolbar';

const STATUS = { attending: 'yes', declined: 'no', pending: 'waiting' } as const;

/** Says what changed under an open form, so the next save is a decision and not a surprise. */
export function RemoteNotice({
  changes,
  events,
  ref,
}: {
  changes: readonly RemoteChange[];
  events: readonly EventDto[];
  ref?: React.Ref<HTMLDivElement>;
}) {
  const t = useTranslations('guests.remote');
  const words = useTranslations('guests.changes');
  const label = useEventLabel();
  const eventName = (id: string) => {
    const event = events.find((e) => e.id === id);
    return event ? label(event) : '';
  };
  const line = (change: RemoteChange) => {
    switch (change.kind) {
      case 'reply':
        return words('by', {
          name: change.name,
          text: words(STATUS[change.status], { event: eventName(change.eventId) }),
        });
      case 'dish':
        return words('by', {
          name: change.name,
          text: t('dish', { event: eventName(change.eventId) }),
        });
      case 'added':
        return t('added', { name: change.name });
      case 'removed':
        return t('removed', { name: change.name });
      case 'person':
        return words('by', {
          name: change.name,
          text: change.fields.map((field) => t(`field.${field}`)).join(', '),
        });
      case 'household':
        return t('household', {
          fields: change.fields.map((field) => t(`field.${field}`)).join(', '),
        });
    }
  };
  return (
    <Notice tone="warn" role="alert" ref={ref} tabIndex={-1}>
      <strong className="block font-medium">{t('title')}</strong>
      {changes.length > 0 ? (
        <ul className="my-1">
          {changes.map((change, index) => (
            <li key={index}>{line(change)}</li>
          ))}
        </ul>
      ) : null}
      {t('body')}
    </Notice>
  );
}
