import type { Locale } from '@wp/config/locales';
import type { SiteContent, SiteEventDto, SiteMediaDto } from '@wp/core/contracts/site';
import { longDate } from '../../lib/format';
import type { CardData } from '../../templates/types';
import { eventTitle } from './event-details';
import { dayMonth, nameList, noWidow, weekday } from './text';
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
  // The card carries the wedding's date, so a gathering on another day must not lend it a place.
  const first = events.find((event) => event.date === wedding.date) ?? events[0];
  // "Дорогі наші Василь" is no sentence, and a label above a name reads like a form: one guest
  // alone is named first, on a line of their own, with the sentence under it.
  const solo = !texts?.greeting && addressees.length === 1;
  return {
    locale,
    partners: [wedding.partner1Name, wedding.partner2Name],
    connector: t('card.connector'),
    overline: noWidow(t('card.overline')),
    intro: noWidow(texts?.intro || t('card.intro')),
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
    salutation: texts?.greeting || t(solo ? 'card.salutationOne' : 'card.salutation'),
    solo,
    single: addressees.length === 1,
    addressees: addressees.length ? nameList(addressees, locale) : t('card.guests'),
    seats: addressees.length || null,
    labels: {
      guest: t(addressees.length > 1 ? 'card.stub.guests' : 'card.stub.guest'),
      place: t('card.stub.place'),
      city: t('card.stub.city'),
      start: t('card.stub.start'),
      seats: t('card.stub.seats'),
    },
    photos: media?.slots,
  };
}
