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

  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      signal,
      keepalive,
      credentials: 'same-origin',
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError('network', 0);
  }
  return readReply<T>(response);
}
