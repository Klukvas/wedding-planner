import { expect } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import { BASE_URL, PASSWORD } from './env.js';

/**
 * Calls the API with the context's own cookies, so it acts as whoever is signed in there.
 * Used for set-up and for checking what a screen claims to have saved.
 */
export function apiFor(context: BrowserContext) {
  const send = async (method: string, path: string, data?: unknown, extra = {}) => {
    const csrf = (await context.cookies()).find((c) => c.name.endsWith('wp_csrf'))?.value;
    return context.request.fetch(`${BASE_URL}/api/v1${path}`, {
      method,
      data,
      headers: { origin: BASE_URL, ...(csrf ? { 'x-csrf-token': csrf } : {}), ...extra },
    });
  };
  // The responses are the product's DTOs; specs read a few fields and assert on them.
  const call = async <T = any>(method: string, path: string, data?: unknown): Promise<T> => {
    const response = await send(method, path, data);
    const text = await response.text();
    expect(response.ok(), `${method} ${path}: ${response.status()} ${text.slice(0, 300)}`).toBe(
      true,
    );
    return (text ? JSON.parse(text) : null) as T;
  };
  return Object.assign(call, { send });
}
export type Api = ReturnType<typeof apiFor>;

export async function register(
  context: BrowserContext,
  account: { email: string; name: string },
): Promise<Api> {
  const api = apiFor(context);
  await api('POST', '/auth/register', { ...account, password: PASSWORD, locale: 'uk' });
  return api;
}
