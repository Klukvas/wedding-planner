import 'server-only';
import { isLocale, type Locale } from '@wp/config/locales';
import { guestSiteSchema, type GuestSiteDto } from '@wp/core/contracts/site';
import type { GuestViewDto, PublicWeddingDto } from '@wp/core/contracts/rsvp';
import { LOCALE_COOKIE } from '@wp/core/http';
import { isArchived } from '@wp/core/time';
import { cookies, headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { negotiateLocale } from '@/i18n/locale';
import { apiGet, ApiError } from '@/lib/server/api';

export const PUBLIC_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type GuestLoad =
  | { state: 'guest'; view: GuestViewDto }
  | { state: 'closed'; view: GuestViewDto }
  | { state: 'anonymous' }
  | { state: 'revoked' };

/** What the visitor's cookie for this wedding allows them to see. */
export const loadGuest = cache(async (publicId: string): Promise<GuestLoad> => {
  if (!PUBLIC_ID.test(publicId)) notFound();
  try {
    const view = await apiGet<GuestViewDto>(`/guest/${publicId}`);
    const past = isArchived(view.wedding.date, view.wedding.timezone, new Date());
    return { state: past ? 'closed' : 'guest', view };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.code === 'unauthenticated') return { state: 'anonymous' };
    if (error.code === 'link_revoked') return { state: 'revoked' };
    throw error;
  }
});

export const loadPublicWedding = cache(async (publicId: string): Promise<PublicWeddingDto> => {
  if (!PUBLIC_ID.test(publicId)) notFound();
  try {
    return await apiGet<PublicWeddingDto>(`/public/weddings/${publicId}`);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'not_found') notFound();
    throw error;
  }
});

/**
 * Template, theme and texts of the wedding site. The API does not send them yet, so every
 * wedding renders with the defaults until it does.
 */
export function siteOf(source: object): GuestSiteDto | null {
  const parsed = guestSiteSchema.safeParse((source as { site?: unknown }).site);
  return parsed.success ? parsed.data : null;
}

/**
 * The language of a guest page: the visitor's own choice, else the language the couple set for
 * this household, else the browser's, always among those the wedding offers.
 */
export async function guestLocale(wedding: {
  locales: readonly Locale[];
  defaultLocale: Locale;
  preferred?: Locale;
}): Promise<Locale> {
  const chosen = (await cookies()).get(LOCALE_COOKIE)?.value;
  if (isLocale(chosen) && wedding.locales.includes(chosen)) return chosen;
  if (wedding.preferred && wedding.preferred !== wedding.defaultLocale) return wedding.preferred;
  const accepted = (await headers()).get('accept-language');
  const browser = accepted ? negotiateLocale(undefined, accepted) : null;
  return browser && wedding.locales.includes(browser) ? browser : wedding.defaultLocale;
}
