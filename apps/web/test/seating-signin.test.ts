import { EXPECTED_USER_HEADER } from '@wp/core/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api/error.js';
import { FloorEngine } from '../src/lib/floor/engine.js';
import { weddingFloorAdapter } from '../src/lib/floor/http-adapter.js';
import { holdSignInWhileUnsaved, signInAgain } from '../src/lib/query/live.js';
import { server, tick } from './floor-server.js';

const USER = 'u1';

afterEach(() => {
  vi.unstubAllGlobals();
});

const drag = (engine: FloorEngine, id: string, x: number) =>
  engine.change((doc) => {
    doc.elements[id]!.x = x;
  });

describe('signing in again while the plan is open', () => {
  const here = () => ({ pathname: '/app/w/1/seating', search: '', assign: vi.fn() });
  const signedOut = new ApiError('unauthenticated', 401);

  it('keeps a saved plan open only for a wrong account before the first failed poll', () => {
    const leave = holdSignInWhileUnsaved(server().editor('a').engine);
    const page = here();
    try {
      const wrongAccount = new ApiError('unauthenticated', 401, { reason: 'wrong_account' });
      expect(signInAgain(wrongAccount, page)).toBe(true);
      expect(page.assign).not.toHaveBeenCalled();

      expect(signInAgain(signedOut, page)).toBe(true);
      expect(page.assign).toHaveBeenCalledWith('/login?next=%2Fapp%2Fw%2F1%2Fseating');
    } finally {
      leave();
    }
  });

  it('holds sign-in only while the editor is open', async () => {
    const page = new EventTarget();
    vi.stubGlobal('window', page);
    const srv = server();
    const ed = srv.editor('a');
    const leave = holdSignInWhileUnsaved(ed.engine);
    ed.hold();
    drag(ed.engine, 't7', 300);
    const waiting = here();
    expect(signInAgain(signedOut, waiting)).toBe(true);
    expect(waiting.assign).not.toHaveBeenCalled();

    leave();
    expect(signInAgain(signedOut, waiting)).toBe(true);
    expect(waiting.assign).toHaveBeenCalledOnce();

    expect(page.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    ed.release();
    await ed.engine.settled();
    await tick();
    const after = here();
    expect(signInAgain(signedOut, after)).toBe(true);
    expect(after.assign).toHaveBeenCalledWith('/login?next=%2Fapp%2Fw%2F1%2Fseating');
  });

  it('keeps the page while the open editor cannot reach the server', async () => {
    const srv = server();
    const ed = srv.editor('a');
    const leave = holdSignInWhileUnsaved(ed.engine);
    ed.down(() => new ApiError('unauthenticated', 401));
    await ed.engine.poll();
    expect(ed.engine.state.link).toBe('signed_out');
    const waiting = here();
    signInAgain(signedOut, waiting);
    expect(waiting.assign).not.toHaveBeenCalled();
    leave();
    const after = here();
    signInAgain(signedOut, after);
    expect(after.assign).toHaveBeenCalled();
  });

  it('still sends a form with unsaved edits elsewhere to sign in', () => {
    const page = { pathname: '/app/w/1/guests', search: '?edit=g1', assign: vi.fn() };
    expect(signInAgain(signedOut, page)).toBe(true);
    expect(page.assign).toHaveBeenCalledWith('/login?next=%2Fapp%2Fw%2F1%2Fguests%3Fedit%3Dg1');
    expect(signInAgain(new ApiError('forbidden', 403), page)).toBe(false);
  });
});

describe('floor requests', () => {
  const reply = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  it.each(['same user', 'another user first'])(
    'saves the pending edit only after the same account signs back in (%s)',
    async (scenario) => {
      const srv = server();
      const base = srv.editor('server').engine.adapter;
      const initial = (await base.load())!;
      let session: string | null = null;
      const savedBy: string[] = [];
      vi.stubGlobal('document', { cookie: '' });
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        const expected = new Headers(init.headers).get(EXPECTED_USER_HEADER);
        if (!session || (expected !== null && expected !== session)) {
          const details = session ? { reason: 'wrong_account' } : undefined;
          return new Response(JSON.stringify({ error: { code: 'unauthenticated', details } }), {
            status: 401,
          });
        }
        savedBy.push(session);
        return reply(await base.updatePlan(1, { widthCm: 2400 }));
      });
      const adapter = weddingFloorAdapter('w', 'e', { userId: USER, versions: false });
      let retry = () => {};
      const engine = new FloorEngine(adapter, initial, {
        wait: () => new Promise<void>((resolve) => (retry = resolve)),
      });
      const leave = holdSignInWhileUnsaved(engine);
      const page = { pathname: '/app/w/1/seating', search: '', assign: vi.fn() };
      engine.updatePlan({ widthCm: 2400 });
      await tick();
      expect(engine.state.link).toBe('signed_out');
      if (scenario === 'another user first') {
        session = 'other';
        retry();
        await tick();
        expect(engine.state).toMatchObject({ link: 'wrong_account', pending: 1 });
        session = null;
        retry();
        await tick();
        expect(engine.state).toMatchObject({ link: 'signed_out', pending: 1 });
        expect(savedBy).toEqual([]);
        signInAgain(new ApiError('unauthenticated', 401), page);
        expect(page.assign).not.toHaveBeenCalled();
      }
      session = USER;
      retry();
      await engine.settled();
      expect(savedBy).toEqual([USER]);
      expect(engine.state).toMatchObject({ link: 'ok', pending: 0, plan: { widthCm: 2400 } });
      signInAgain(new ApiError('unauthenticated', 401), page);
      expect(page.assign).toHaveBeenCalledOnce();
      leave();
    },
  );

  it('binds reads, retries, seating and version requests to the original account', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => reply({ versions: [] }));
    vi.stubGlobal('fetch', fetcher);
    const browser = { cookie: 'wp_csrf=first' };
    vi.stubGlobal('document', browser);
    const adapter = weddingFloorAdapter('w', 'e', { userId: USER, versions: true });
    await adapter.load();
    await adapter.changes(1);
    await adapter.updatePlan(1, { widthCm: 2400 });
    browser.cookie = 'wp_csrf=second';
    await adapter.updatePlan(1, { widthCm: 2400 });
    await adapter.seating!.autoseat(false);
    await adapter.seating!.releaseDeclined();
    const [url, init] = fetcher.mock.calls.at(-1)!;
    expect(url).toMatch(/\/seating\/release-declined$/);
    expect(init.body).toBe(JSON.stringify({}));
    await adapter.versions!.list();
    await adapter.versions!.save('one');
    await adapter.versions!.preview('v');
    await adapter.versions!.restore('v');
    await adapter.versions!.remove('v');
    for (const [, init] of fetcher.mock.calls) {
      expect(init.headers).toMatchObject({ [EXPECTED_USER_HEADER]: USER });
    }
    expect(fetcher.mock.calls[3]![1].headers).toMatchObject({
      'if-match': '"1"',
      'x-csrf-token': 'second',
    });
  });

  it('uses keepalive for floor writes below 60,000 bytes', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => reply({}));
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('document', { cookie: '' });
    const adapter = weddingFloorAdapter('w', 'e', { userId: USER, versions: false });
    const element = { id: 't1', type: 'round' as const, x: 0, y: 0, w: 180, h: 180 };
    await adapter.createElement(element);
    await adapter.restoreElement('t1', 2);
    await adapter.moveElements([{ id: 't1', revision: 1, x: 5, y: 5 }]);
    await adapter.updatePlan(1, { widthCm: 2400 });
    await adapter.seating!.batch([{ guestId: 'g1', expect: null, to: null }], 3);
    await adapter.updateElement('t1', 1, { x: 9 });
    await adapter.removeElement('t1', 1);
    expect(fetcher.mock.calls.map(([, init]) => init.keepalive)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ]);

    fetcher.mockClear();
    const text = 'я'.repeat(29_994) + 'x';
    await adapter.updateElement('t1', 1, { text: text.slice(1) + 'x' });
    await adapter.updateElement('t1', 1, { text });
    expect(fetcher.mock.calls.map(([, init]) => init.keepalive)).toEqual([true, false]);
    fetcher.mockClear();
    const many = Array.from({ length: 2000 }, (_, i) => ({ id: `t${i}`, revision: 1, x: i, y: i }));
    await adapter.moveElements(many);
    await adapter.createElement({ ...element, text: 'x'.repeat(61_000) });
    await adapter.seating!.batch(
      Array.from({ length: 1500 }, (_, i) => ({ guestId: `guest-${i}`, expect: null, to: null })),
    );
    expect(fetcher.mock.calls.map(([, init]) => init.keepalive)).toEqual([false, false, false]);
  });
});
