import type { Locale } from '@wp/config/locales';
import type { SiteContent, SiteEventDto, SiteMediaDto } from '@wp/core/contracts/site';
import { longDate } from '@/lib/format';
import type { CardData } from '@/templates/types';
import { eventTitle } from './event-details';
import { dayMonth, nameList, weekday } from './text';
import type { Translate } from './translator';

export interface CardSource {
  locale: Locale;
  fallback: Locale;
  wedding: { partner1Name: string; partner2Name: string; date: string; city?: string | null };
  /** The reader's events in order; empty for an anonymous visitor. */
  events: readonly SiteEventDto[];
  content?: SiteContent;
  /** First names of the household; empty when nobody in particular is reading. */
  addressees: readonly string[];
  media?: SiteMediaDto;
  /** The `invitation` dictionary. */
  t: Translate;
}

export function cardModel(source: CardSource): CardData {
  const { locale, fallback, wedding, events, content, addressees, media, t } = source;
  const texts = content?.[locale];
  const title = (event: SiteEventDto) => eventTitle(event, locale, fallback, t);
  const first = events[0];
  return {
    locale,
    partners: [wedding.partner1Name, wedding.partner2Name],
    connector: t('card.connector'),
    overline: t('card.overline'),
    intro: texts?.intro || t('card.intro'),
    date: wedding.date,
    weekday: weekday(wedding.date, locale),
    dateText: longDate(wedding.date, locale),
    city: wedding.city || null,
    venue: first?.venueName ?? null,
    firstEvent: first ? { title: title(first), time: first.startTime } : null,
    events: events.map((event) => ({
      title: title(event),
      time: event.startTime,
      venue: event.venueName,
      day: event.date === wedding.date ? null : dayMonth(event.date, locale),
    })),
    salutation: texts?.greeting || t('card.salutation'),
    addressees: addressees.length ? nameList(addressees, locale) : t('card.guests'),
    photos: media?.slots,
  };
}
