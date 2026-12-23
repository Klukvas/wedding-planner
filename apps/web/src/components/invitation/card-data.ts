import 'server-only';
import type { Locale } from '@wp/config/locales';
import type { GuestSiteDto } from '@wp/core/contracts/site';
import { getTranslations } from 'next-intl/server';
import { longDate } from '@/lib/format';
import type { CardData } from '@/templates/types';
import { eventTitle, type GuestEvent } from './event-details';
import { weekday } from './text';

interface Source {
  partner1Name: string;
  partner2Name: string;
  date: string;
  city?: string;
}

export async function buildCardData({
  locale,
  fallback,
  wedding,
  firstEvent,
  site,
}: {
  locale: Locale;
  fallback: Locale;
  wedding: Source;
  firstEvent?: GuestEvent;
  site: GuestSiteDto | null;
}): Promise<CardData> {
  const t = await getTranslations({ locale, namespace: 'invitation' });
  return {
    locale,
    partners: [wedding.partner1Name, wedding.partner2Name],
    connector: t('card.connector'),
    overline: t('card.overline'),
    intro: site?.content[locale]?.intro || t('card.intro'),
    date: wedding.date,
    weekday: weekday(wedding.date, locale),
    dateText: longDate(wedding.date, locale),
    city: wedding.city ?? null,
    venue: firstEvent?.venueName ?? null,
    firstEvent: firstEvent
      ? { title: eventTitle(firstEvent, locale, fallback, t), time: firstEvent.startTime }
      : null,
  };
}
