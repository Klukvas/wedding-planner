import type { Locale } from '@wp/config/locales';
import { LOCALE_COOKIE } from '@wp/core/http';

export function hasLocaleCookie(): boolean {
  return document.cookie.split('; ').some((pair) => pair.startsWith(`${LOCALE_COOKIE}=`));
}

export function setLocaleCookie(locale: Locale): void {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}
