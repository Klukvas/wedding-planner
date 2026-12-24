import type { Locale } from '@wp/config/locales';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import type { SiteEventDto } from '@wp/core/contracts/site';
import { localized } from './text';

export type GuestEvent = GuestViewDto['events'][number];
type KindName = (key: `events.${SiteEventDto['kind']}`) => string;

export const eventTitle = (
  event: Pick<SiteEventDto, 'title' | 'kind'>,
  locale: Locale,
  fallback: Locale,
  // Accepts both a typed server dictionary and the plain lookup shared components get.
  t: KindName | ((key: string) => string),
): string =>
  localized(event.title, locale, fallback) ??
  (t as (key: string) => string)(`events.${event.kind}`);

export function mapLink(
  event: Pick<SiteEventDto, 'mapUrl' | 'latitude' | 'longitude' | 'address' | 'venueName'>,
): string | null {
  if (event.mapUrl) return event.mapUrl;
  const query =
    event.latitude !== null && event.longitude !== null
      ? `${event.latitude},${event.longitude}`
      : event.address && [event.venueName, event.address].filter(Boolean).join(', ');
  return query
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
    : null;
}

export const eventLocation = (event: Pick<SiteEventDto, 'venueName' | 'address'>): string =>
  [event.venueName, event.address].filter(Boolean).join(', ');
