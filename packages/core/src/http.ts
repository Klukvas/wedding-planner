/** Names shared by the API and the web app. With secure cookies each gets the __Host- prefix. */
export const SESSION_COOKIE = 'wp_session';
export const CSRF_COOKIE = 'wp_csrf';
export const guestCookie = (weddingPublicId: string) => `wp_g_${weddingPublicId}`;
export const guestCsrfCookie = (weddingPublicId: string) => `wp_gc_${weddingPublicId}`;
export const CSRF_HEADER = 'x-csrf-token';
export const LOCALE_COOKIE = 'wp_locale';
