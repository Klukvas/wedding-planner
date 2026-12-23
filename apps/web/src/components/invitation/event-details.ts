import type { Locale } from '@wp/config/locales';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { localized } from './text';

export type GuestEvent = GuestViewDto['events'][number];
type KindName = (key: `events.${GuestEvent['kind']}`) => string;

export const eventTitle = (
  event: GuestEvent,
  locale: Locale,
  fallback: Locale,
  t: KindName,
): string => localized(event.title, locale, fallback) ?? t(`events.${event.kind}`);

export function mapLink(event: GuestEvent): string | null {
  if (event.mapUrl) return event.mapUrl;
  const query =
    event.latitude !== null && event.longitude !== null
      ? `${event.latitude},${event.longitude}`
      : event.address && [event.venueName, event.address].filter(Boolean).join(', ');
  return query
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
    : null;
}

export const eventLocation = (event: GuestEvent): string =>
  [event.venueName, event.address].filter(Boolean).join(', ');
