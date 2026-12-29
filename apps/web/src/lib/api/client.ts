'use client';

import { CSRF_COOKIE, CSRF_HEADER, guestCsrfCookie } from '@wp/core/http';
import { ApiError, readReply } from './error';

export { ApiError };

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Sent as JSON; FormData is sent as is. */
  body?: unknown;
  headers?: Record<string, string>;
  /** Public id of the wedding when the caller is a guest. */
  guest?: string;
  signal?: AbortSignal;
  keepalive?: boolean;
}

/**
 * A connection that died silently, as on a phone that changed networks, never answers, and a
 * busy dialog cannot be left until it does. Ordinary requests answer in well under a second and
 * files are downloaded by links, not here, so 45 s leaves a slow mobile network room for the
 * largest list. In production nothing between the browser and the API ends a slow answer sooner
 * (Caddy sends /api straight on), so a request cut off here may still have been done; callers
 * check what the server did. The kinds below that can rightly take longer have no limit.
 */
export const ANSWER_LIMIT_MS = 45_000;

/** Sending a file, importing a guest list or reissuing every link can rightly take longer. */
const LONG = [/\/guests\/import\//, /[?&]reissueLinks=true/];

const limitFor = (path: string, body: unknown) =>
  body instanceof FormData || LONG.some((pattern) => pattern.test(path)) ? null : ANSWER_LIMIT_MS;

/** The caller's signal joined with a timer, telling the timer's expiry apart from the caller's. */
function deadline(ms: number | null, signal?: AbortSignal) {
  if (ms === null) return { signal, expired: () => false, clear: () => {} };
  const controller = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, ms);
  const forward = () => controller.abort(signal?.reason);
  if (signal?.aborted) forward();
  else signal?.addEventListener('abort', forward, { once: true });
  return {
    signal: controller.signal,
    expired: () => expired,
    clear: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    },
  };
}

function readCookie(name: string): string | undefined {
  for (const pair of document.cookie.split('; ')) {
    const [key, ...value] = pair.split('=');
    if (key === `__Host-${name}` || key === name) return decodeURIComponent(value.join('='));
  }
  return undefined;
}

/** Calls the API through the web origin. `path` starts after /api/v1. */
export async function api<T = void>(path: string, options: ApiOptions = {}): Promise<T> {
  const { method = 'GET', body, guest, signal, keepalive } = options;
  const headers: Record<string, string> = { accept: 'application/json', ...options.headers };
  const csrf = readCookie(guest ? guestCsrfCookie(guest) : CSRF_COOKIE);
  if (method !== 'GET' && csrf) headers[CSRF_HEADER] = csrf;
  const isForm = body instanceof FormData;
  if (body !== undefined && !isForm) headers['content-type'] = 'application/json';

  const limit = deadline(limitFor(path, body), signal);
  try {
    const response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      signal: limit.signal,
      keepalive,
      credentials: 'same-origin',
    });
    // The limit covers the body too: an answer can stall halfway.
    return await readReply<T>(response);
  } catch (error) {
    if (signal?.aborted) throw error;
    // Out of time is the same as no answer, so callers check what the server did.
    if (error instanceof ApiError && !limit.expired()) throw error;
    throw new ApiError('network', 0);
  } finally {
    limit.clear();
  }
}
