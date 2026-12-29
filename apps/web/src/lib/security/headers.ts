import { METRILARK_ORIGIN } from '../metrilark/config';

/** Paths whose URL carries a secret or personal content: never indexed, never sent as referrer. */
const PRIVATE_PATHS = /^\/(i|g|find|t|unsubscribe|consent|verify|reset|join)(\/|$)/;

/** Request header through which the proxy tells rendering which page was asked for. */
export const PATH_HEADER = 'x-wp-path';

/** The signed-in area. Without a session cookie the proxy sends visitors to sign in. */
export const needsSession = (pathname: string) => /^\/(app|studio)(\/|$)/.test(pathname);

export const isPrivatePath = (pathname: string) => PRIVATE_PATHS.test(pathname);

export function contentSecurityPolicy(options: {
  nonce: string;
  isDev: boolean;
  https: boolean;
  /** Opens the policy for the page counter; only the proxy decides, per request. */
  counter?: boolean;
}): string {
  const { nonce, isDev, https, counter = false } = options;
  const counterOrigin = counter ? ` ${METRILARK_ORIGIN}` : '';
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}${counterOrigin}`,
    // The dev server injects style tags without a nonce.
    isDev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    // Animation and canvas libraries position elements through style attributes.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${isDev ? ' ws: wss:' : ''}${counterOrigin}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

export function pageHeaders(pathname: string, https: boolean): Record<string, string> {
  const secret = isPrivatePath(pathname);
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Referrer-Policy': secret ? 'no-referrer' : 'strict-origin-when-cross-origin',
    ...(pathname.startsWith('/t/') ? { 'Cache-Control': 'private, no-store' } : {}),
    ...(secret ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
    ...(https ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  };
}
