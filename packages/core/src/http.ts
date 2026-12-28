/** Names shared by the API and the web app. With secure cookies each gets the __Host- prefix. */
export const SESSION_COOKIE = 'wp_session';
export const CSRF_COOKIE = 'wp_csrf';
export const guestCookie = (weddingPublicId: string) => `wp_g_${weddingPublicId}`;
export const guestCsrfCookie = (weddingPublicId: string) => `wp_gc_${weddingPublicId}`;
export const CSRF_HEADER = 'x-csrf-token';
/** A page may restrict a request to its original account. Only the session proves identity. */
export const EXPECTED_USER_HEADER = 'x-wp-expected-user';
export const LOCALE_COOKIE = 'wp_locale';
/**
 * Set by the web server on calls made while rendering: it cannot pass cookies back to the
 * browser, so the API must not move the session expiry on them.
 */
export const SERVER_RENDER_HEADER = 'x-wp-server-render';
