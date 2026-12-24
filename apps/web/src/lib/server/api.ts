import 'server-only';
import { apiInternalUrl, webOrigin } from '@wp/config/runtime';
import type { MeResponse } from '@wp/core/contracts/auth';
import { SERVER_RENDER_HEADER } from '@wp/core/http';
import { cookies, headers } from 'next/headers';
import { internalHeaders } from '../security/forwarding';
import { ApiError, readReply } from '../api/error';

export { ApiError };

/** Calls the API on behalf of the current browser request: its cookies and address. */
export async function apiRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const [incoming, jar] = await Promise.all([headers(), cookies()]);
  const outgoing = new Headers(init.headers);
  const cookie = jar.toString();
  if (cookie) outgoing.set('cookie', cookie);
  outgoing.set(SERVER_RENDER_HEADER, '1');
  const userAgent = incoming.get('user-agent');
  if (userAgent) outgoing.set('user-agent', userAgent);
  for (const [name, value] of Object.entries(internalHeaders(incoming.get('x-forwarded-for')))) {
    outgoing.set(name, value);
  }
  // The API accepts changes only from a known origin; here the web server itself asks.
  if (init.method && init.method !== 'GET') outgoing.set('origin', webOrigin());
  return fetch(`${apiInternalUrl()}/api/v1${path}`, {
    ...init,
    headers: outgoing,
    cache: 'no-store',
  });
}

export async function apiGet<T>(path: string): Promise<T> {
  return readReply<T>(await apiRequest(path));
}

/** The signed-in user, or null. */
export async function getMe(): Promise<MeResponse | null> {
  try {
    return await apiGet<MeResponse>('/auth/me');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}
