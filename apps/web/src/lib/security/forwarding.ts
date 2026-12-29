import {
  DEV_INTERNAL_API_SECRET,
  INTERNAL_AUTH_HEADER,
  INTERNAL_IP_HEADER,
} from '@wp/config/runtime';

type Env = Record<string, string | undefined>;

/**
 * The browser address as seen by the outermost trusted reverse proxy. Each trusted proxy
 * appends to X-Forwarded-For, so it is counted from the right; anything left of it was
 * supplied by the client. Production must run behind at least one such proxy.
 */
export function browserIp(forwardedFor: string | null, trustedHops: number): string {
  const chain = (forwardedFor ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return chain[Math.max(0, chain.length - Math.max(1, trustedHops))] ?? 'unknown';
}

/** The secret the API trusts the web server by; the development one outside production. */
export function internalSecret(env: Env = process.env): string {
  // Without the real secret the API would see every visitor as one address.
  if (env.NODE_ENV === 'production' && !env.INTERNAL_API_SECRET) {
    throw new Error('INTERNAL_API_SECRET is required in production');
  }
  return env.INTERNAL_API_SECRET || DEV_INTERNAL_API_SECRET;
}

/** Headers that let the API trust the client address. Always overwrite incoming values. */
export function internalHeaders(
  forwardedFor: string | null,
  env: Env = process.env,
): Record<string, string> {
  return {
    [INTERNAL_AUTH_HEADER]: internalSecret(env),
    [INTERNAL_IP_HEADER]: browserIp(forwardedFor, Number(env.TRUSTED_PROXY_HOPS || 1)),
  };
}
