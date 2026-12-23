'use client';

import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { GuestListDto } from '@wp/core/contracts/guests';
import { useLocale, useTranslations } from 'next-intl';
import { localized } from '@/components/events/event-text';

/** What the quick chips below do not say about one event. */
export function EventSummary({
  event,
  counters,
}: {
  event: EventDto;
  counters: GuestListDto['counters'][number];
}) {
  const t = useTranslations('guests.summary');
  const locale = useLocale() as Locale;
  const figures = [
    { key: 'opened', value: String(counters.opened) },
    { key: 'answered', value: String(counters.answered) },
    counters.children > 0
      ? {
          key: 'children',
          value: t('of', { count: counters.childrenComing, total: counters.children }),
        }
      : null,
  ].filter((figure) => figure !== null);
  const dishes = event.menu.length > 0 ? counters.byDish.filter((dish) => dish.count > 0) : [];

  return (
    <div className="mb-3 text-small text-text-muted tabular-nums">
      <dl className="flex flex-wrap gap-x-4">
        {figures.map((figure) => (
          <div key={figure.key} className="flex gap-1">
            <dt>{t(figure.key as 'opened')}</dt>
            <dd className="text-text">{figure.value}</dd>
          </div>
        ))}
      </dl>
      {dishes.length > 0 ? (
        <dl className="flex flex-wrap gap-x-4">
          {dishes.map((dish) => {
            const option = event.menu.find((o) => o.id === dish.menuOptionId);
            return (
              <div key={dish.menuOptionId ?? 'none'} className="flex gap-1">
                <dt>{option ? localized(option.label, locale) : t('noDish')}</dt>
                <dd className="text-text">{dish.count}</dd>
              </div>
            );
          })}
        </dl>
      ) : null}
    </div>
  );
}
