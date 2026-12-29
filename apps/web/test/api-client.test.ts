import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_LIMIT_MS, api } from '../src/lib/api/client.js';
import { ApiError } from '../src/lib/api/error.js';

/** A server that never answers; like a real fetch, only the signal ends the wait. */
const silent = (_url: string, init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  });

/** Headers arrive, then the body stops halfway. */
const stalled = async (_url: string, init: RequestInit) => {
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new TextEncoder().encode('{"households":['));
      init.signal?.addEventListener('abort', () => stream.error(init.signal!.reason));
    },
  });
  return new Response(body, { status: 200 });
};

/** Settles the call or reports that it is still waiting. */
async function after<T>(call: Promise<T>, ms: number) {
  const outcome = call.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.advanceTimersByTimeAsync(ms);
  return Promise.race([outcome, Promise.resolve('waiting' as const)]);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { cookie: '' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a request without an answer', () => {
  it('ends as a network failure once the limit passes', async () => {
    vi.stubGlobal('fetch', vi.fn(silent));
    const call = api('/weddings/w/guests/bulk', { method: 'POST', body: { guestIds: ['a'] } });
    expect(await after(call, ANSWER_LIMIT_MS - 1)).toBe('waiting');
    expect(await after(call, 1)).toEqual({ error: new ApiError('network', 0) });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends the same way when the body stalls halfway', async () => {
    vi.stubGlobal('fetch', vi.fn(stalled));
    const outcome = await after(api('/weddings/w/guests'), ANSWER_LIMIT_MS);
    expect(outcome).toEqual({ error: new ApiError('network', 0) });
  });

  it.each([
    ['an upload', '/weddings/w/site/photos', new FormData()],
    ['a guest import', '/weddings/w/guests/import/commit', { previewId: 'p' }],
    ['a link reissue', '/weddings/w/studio?confirm=true&reissueLinks=true', undefined],
  ])('is not cut short for %s', async (_name, path, body) => {
    vi.stubGlobal('fetch', vi.fn(silent));
    const call = api(path, { method: 'POST', body });
    expect(await after(call, 10 * ANSWER_LIMIT_MS)).toBe('waiting');
  });
});

describe('the caller', () => {
  it('still cancels with its own signal', async () => {
    vi.stubGlobal('fetch', vi.fn(silent));
    const cancel = new AbortController();
    const call = api('/weddings/w/guests', { signal: cancel.signal });
    const reason = new DOMException('left the page', 'AbortError');
    cancel.abort(reason);
    expect(await after(call, 0)).toEqual({ error: reason });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gets a quick refusal as before and leaves no timer behind', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: { code: 'stale_version' } }, { status: 409 })),
    );
    const outcome = await after(api('/weddings/w/households/h', { method: 'PATCH', body: {} }), 0);
    expect(outcome).toEqual({ error: new ApiError('stale_version', 409) });
    expect(vi.getTimerCount()).toBe(0);
  });
});
