import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api/error.js';
import type { FloorEngine } from '../src/lib/floor/engine.js';
import type { JournalLocks, JournalStorage } from '../src/lib/floor/journal.js';
import { holdSignInWhileUnsaved, keepUnsent } from '../src/lib/floor/keep-unsent.js';
import { signInAgain } from '../src/lib/query/live.js';
import { server, tick } from './floor-server.js';

const memoryStorage = (): JournalStorage & { items: Map<string, string> } => {
  const items = new Map<string, string>();
  return {
    items,
    get length() {
      return items.size;
    },
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
};

/** Web Locks of one browser; `close` is the tab going away with every lock it held. */
const browserTabs = () => {
  const held = new Map<string, symbol>();
  return (): JournalLocks & { close: () => void } => {
    const owner = Symbol('tab');
    return {
      async request(name, options, callback) {
        if (held.has(name)) {
          if (options.ifAvailable) return callback(null);
          throw new Error('the test never waits for a lock');
        }
        held.set(name, owner);
        try {
          return await callback({ name });
        } finally {
          if (held.get(name) === owner) held.delete(name);
        }
      },
      close: () => {
        for (const [name, by] of held) if (by === owner) held.delete(name);
      },
    };
  };
};

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await tick();
};

const drag = (engine: FloorEngine, id: string, x: number) =>
  engine.change((doc) => {
    doc.elements[id]!.x = x;
  });

describe('an ended session while the plan has unsent edits', () => {
  const here = () => ({ pathname: '/app/w/1/seating', search: '', assign: vi.fn() });
  const signedOut = new ApiError('unauthenticated', 401);

  it('keeps the page while edits wait, and signs in again once they are sent', async () => {
    const srv = server();
    const ed = srv.editor('a');
    const leave = holdSignInWhileUnsaved(ed.engine);
    ed.hold();
    drag(ed.engine, 't7', 300);
    const waiting = here();
    expect(signInAgain(signedOut, waiting)).toBe(true);
    expect(waiting.assign).not.toHaveBeenCalled();

    // Leaving the editor does not let go while the edit is still on its way.
    leave();
    expect(signInAgain(signedOut, waiting)).toBe(true);
    expect(waiting.assign).not.toHaveBeenCalled();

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

  it('lets go once the editor is left, since the browser keeps the edit for the next open', async () => {
    const srv = server();
    const storage = memoryStorage();
    const tab = browserTabs();
    const locks = tab();
    const ed = srv.editor('a');
    ed.engine.connect();
    const leave = keepUnsent(ed.engine, { userId: 'u1', storage, locks, onRestored: () => {} });
    await settle();
    ed.down(() => signedOut);
    drag(ed.engine, 't7', 300);
    await settle();
    expect(ed.engine.state.pending).toBeGreaterThan(0);
    const open = here();
    expect(signInAgain(signedOut, open)).toBe(true);
    expect(open.assign).not.toHaveBeenCalled();

    // The 401 is asked again for ever; other pages must still be able to sign in.
    leave();
    const left = here();
    expect(signInAgain(signedOut, left)).toBe(true);
    expect(left.assign).toHaveBeenCalledWith('/login?next=%2Fapp%2Fw%2F1%2Fseating');
    expect(storage.items.size).toBe(1);

    // The tab still sends the edit itself, so no other page takes it in meanwhile.
    let restored = 0;
    const other = srv.editor('b');
    other.engine.connect();
    keepUnsent(other.engine, {
      userId: 'u1',
      storage,
      locks: tab(),
      onRestored: (n) => (restored = n),
    });
    await settle();
    expect(restored).toBe(0);
    expect(storage.items.size).toBe(1);

    // Signing in reloads the tab; the next open makes the edit again.
    locks.close();
    const next = srv.editor('c');
    next.engine.connect();
    keepUnsent(next.engine, {
      userId: 'u1',
      storage,
      locks: tab(),
      onRestored: (n) => (restored = n),
    });
    await settle();
    await next.engine.settled();
    expect(restored).toBe(1);
    expect(srv.element('t7').x).toBe(300);
    expect(storage.items.size).toBe(0);
  });

  it('still sends a form with unsaved edits elsewhere to sign in', () => {
    const page = { pathname: '/app/w/1/guests', search: '?edit=g1', assign: vi.fn() };
    expect(signInAgain(signedOut, page)).toBe(true);
    expect(page.assign).toHaveBeenCalledWith('/login?next=%2Fapp%2Fw%2F1%2Fguests%3Fedit%3Dg1');
    expect(signInAgain(new ApiError('forbidden', 403), page)).toBe(false);
  });
});
