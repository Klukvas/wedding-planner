import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FloorAdapter } from '../src/lib/floor/adapter.js';
import { FloorEngine, type Notice } from '../src/lib/floor/engine.js';
import { weddingFloorAdapter } from '../src/lib/floor/http-adapter.js';
import {
  clearJournals,
  ENTRY_TTL_MS,
  FloorJournal,
  SILENT_TAB_MS,
  type JournalLocks,
  type JournalStorage,
} from '../src/lib/floor/journal.js';
import { keepUnsent } from '../src/lib/floor/keep-unsent.js';
import { server, tick, type Server } from './floor-server.js';

const USER = 'u1';
const PREFIX = `wp-floor:v1:${USER}:p:`;

class MemoryStorage implements JournalStorage {
  readonly items = new Map<string, string>();
  failing = false;
  get length() {
    return this.items.size;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.failing) throw new DOMException('full', 'QuotaExceededError');
    this.items.set(key, value);
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  /** Entries of this person's tabs on the plan. */
  kept() {
    return [...this.items.keys()].filter((key) => key.startsWith(PREFIX));
  }
}

/** Web Locks shared by the tabs of one browser; a closed tab lets go of everything it held. */
class Browser {
  private readonly held = new Map<string, symbol>();
  tab(): JournalLocks & { close: () => void } {
    const owner = Symbol('tab');
    const locks = this.held;
    return {
      async request(name, options, callback) {
        const free = !locks.has(name);
        if (options.ifAvailable && !free) return callback(null);
        if (!free) throw new Error('the test never waits for a lock');
        locks.set(name, owner);
        try {
          return await callback({ name });
        } finally {
          if (locks.get(name) === owner) locks.delete(name);
        }
      },
      close: () => {
        for (const [name, by] of locks) if (by === owner) locks.delete(name);
      },
    };
  }
}

/**
 * A browser tab with the editor open. `cut`: requests never reach the server. `deaf`: they do,
 * but the reply never comes back, as when the page closes with a keepalive request out.
 */
async function openTab(
  srv: Server,
  name: string,
  {
    storage,
    browser,
    locks = browser?.tab() ?? null,
  }: {
    storage: MemoryStorage;
    browser?: Browser;
    locks?: (JournalLocks & { close?: () => void }) | null;
  },
) {
  const ed = srv.editor(name);
  let mode: 'ok' | 'cut' | 'deaf' = 'ok';
  const never = new Promise<never>(() => {});
  const through =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (mode === 'cut') return never;
      const result = await run(...args);
      return mode === 'deaf' ? never : result;
    };
  const base = ed.engine.adapter;
  const seating = base.seating!;
  const adapter: FloorAdapter = {
    ...base,
    createElement: through(base.createElement),
    updateElement: through(base.updateElement),
    removeElement: through(base.removeElement),
    restoreElement: through(base.restoreElement),
    moveElements: through(base.moveElements),
    updatePlan: through(base.updatePlan),
    seating: { ...seating, batch: through(seating.batch) },
  };
  const engine = new FloorEngine(adapter, (await base.load())!, { wait: () => tick() });
  const notices: Notice[] = [];
  engine.subscribeNotices((n) => n.kind !== 'remote' && notices.push(n));
  engine.connect();
  let restored = 0;
  const leave = keepUnsent(engine, {
    userId: USER,
    storage,
    locks,
    onRestored: (count) => (restored = count),
  });
  await settle();
  return {
    ed,
    engine,
    notices,
    kinds: () => notices.map((n) => n.kind),
    restored: () => restored,
    cut: () => (mode = 'cut'),
    deaf: () => (mode = 'deaf'),
    leave,
    /** The tab is closed: whatever it was sending is gone with it. */
    close: () => {
      mode = 'cut';
      locks?.close?.();
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await tick();
};

const drag = (engine: FloorEngine, id: string, x: number) =>
  engine.change((doc) => {
    doc.elements[id]!.x = x;
  });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('unsent edits of a closed tab', () => {
  it('makes two edits of one table again, the first of them in flight when the tab closed', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    a.cut();
    drag(a.engine, 't7', 300);
    drag(a.engine, 't7', 400);
    a.close();
    expect(srv.element('t7').x).toBe(200);

    const b = await openTab(srv, 'b', { storage, browser });
    await b.engine.settled();
    expect(srv.element('t7').x).toBe(400);
    expect(b.restored()).toBe(2);
    expect(b.notices).toEqual([]);
    expect(storage.kept()).toEqual([]);
  });

  it('reads the plan again only when a tab has left something', async () => {
    const srv = server();
    const reload = vi.spyOn(FloorEngine.prototype, 'reload');
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    expect(reload).not.toHaveBeenCalled();
    a.cut();
    drag(a.engine, 't7', 300);
    a.close();

    await openTab(srv, 'b', { storage, browser });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('applies the second drag when only the first reached the server', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    a.deaf();
    drag(a.engine, 't7', 300);
    drag(a.engine, 't7', 400);
    await settle();
    a.close();
    expect(srv.element('t7').x).toBe(300);

    const b = await openTab(srv, 'b', { storage, browser });
    await b.engine.settled();
    // As one edit from 200 to 400 it would be refused: the server is at 300 by then.
    expect(srv.element('t7').x).toBe(400);
    expect(b.restored()).toBe(1);
    expect(b.notices).toEqual([]);
  });

  it('refuses an edit whose value a co-editor has changed meanwhile, and says so', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    a.cut();
    drag(a.engine, 't7', 300);
    a.close();
    const partner = srv.editor('partner');
    drag(partner.engine, 't7', 900);
    await partner.engine.settled();

    const b = await openTab(srv, 'b', { storage, browser });
    await b.engine.settled();
    expect(srv.element('t7').x).toBe(900);
    expect(b.kinds()).toEqual(['conflict']);
    expect(b.restored()).toBe(0);
  });

  it('sends nothing again for an edit that already landed', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    a.deaf();
    drag(a.engine, 't7', 300);
    await settle();
    a.close();

    const b = await openTab(srv, 'b', { storage, browser });
    await b.engine.settled();
    expect(b.ed.writes()).toBe(0);
    expect(srv.log.filter((entry) => entry.key === 't7.position')).toHaveLength(1);
    expect(b.notices).toEqual([]);
    expect(b.restored()).toBe(0);
    expect(storage.kept()).toEqual([]);
  });

  it('keeps and makes again a change of the hall size', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    a.cut();
    a.engine.updatePlan({ widthCm: 2400 });
    a.close();

    const b = await openTab(srv, 'b', { storage, browser });
    await b.engine.settled();
    expect(srv.plan().widthCm).toBe(2400);
    expect(b.restored()).toBe(1);
  });

  it('keeps and makes again a change of the hall shape, with the edits beside it', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    a.cut();
    const parts = [
      { kind: 'cut', corner: 'ne', w: 300, h: 400 },
      { kind: 'annex', side: 'left', offset: 200, length: 500, depth: 300 },
    ] as const;
    a.engine.updatePlan({ parts: [...parts] });
    a.engine.updatePlan({ widthCm: 2400 });
    a.close();

    const b = await openTab(srv, 'b', { storage, browser });
    await b.engine.settled();
    expect(srv.plan().parts).toEqual(parts);
    expect(srv.plan().widthCm).toBe(2400);
    expect(b.restored()).toBe(2);
  });

  it('brings back a table that was added and never sent', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    a.cut();
    a.engine.change((doc) => {
      doc.elements.t9 = { ...doc.elements.t7!, id: 't9', x: 1200, tableLabel: '9' };
    });
    a.close();

    const b = await openTab(srv, 'b', { storage, browser });
    await b.engine.settled();
    expect(srv.element('t9')).toMatchObject({ x: 1200, deleted: false });
  });

  it('refuses a kept autoseat proposal once the plan has changed since', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    const proposal = await a.engine.adapter.seating!.autoseat(false);
    a.cut();
    a.engine.applyProposal(proposal.ops, proposal.revision);
    a.close();
    const partner = srv.editor('partner');
    drag(partner.engine, 't7', 900);
    await partner.engine.settled();

    const b = await openTab(srv, 'b', { storage, browser });
    await b.engine.settled();
    expect(srv.seat('g1')).toBeNull();
    expect(b.kinds()).toContain('seats_conflict');
  });

  it('does not keep undo and redo, nor what an unsent undo takes back', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    drag(a.engine, 't8', 700);
    await a.engine.settled();
    a.cut();
    a.engine.undo();
    drag(a.engine, 't7', 300);
    a.engine.undo();
    expect(a.engine.queued()).toEqual([]);
    expect(storage.kept()).toEqual([]);
    a.engine.redo();
    expect(a.engine.queued()).toMatchObject([{ writes: [{ kind: 'element', id: 't7' }] }]);
  });
});

describe('which kept edits a page takes in', () => {
  it('leaves the entry of a tab that is still open alone', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const browser = new Browser();
    const a = await openTab(srv, 'a', { storage, browser });
    a.cut();
    drag(a.engine, 't7', 300);

    const b = await openTab(srv, 'b', { storage, browser });
    await b.engine.settled();
    expect(b.restored()).toBe(0);
    expect(b.ed.writes()).toBe(0);
    expect(storage.kept()).toHaveLength(1);
  });

  it('ignores broken entries and those of somebody else', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    const foreign = `wp-floor:v1:u2:p:tab`;
    const action = {
      intent: 1,
      writes: [
        {
          kind: 'element',
          id: 't7',
          prop: 'position',
          before: { x: 200, y: 500 },
          after: { x: 300, y: 500 },
        },
      ],
    };
    storage.setItem(`${PREFIX}junk`, '{not json');
    storage.setItem(
      `${PREFIX}odd`,
      JSON.stringify({
        v: 1,
        at: 1,
        planId: 'p',
        userId: USER,
        actions: [{ ...action, writes: [{ ...action.writes[0], prop: 'evil' }] }],
      }),
    );
    storage.setItem(
      `${PREFIX}moved`,
      JSON.stringify({ v: 1, at: Date.now() - 1, planId: 'p', userId: 'u2', actions: [action] }),
    );
    storage.setItem(
      foreign,
      JSON.stringify({ v: 1, at: Date.now() - 1, planId: 'p', userId: 'u2', actions: [action] }),
    );

    const b = await openTab(srv, 'b', { storage, browser: new Browser() });
    await b.engine.settled();
    expect(srv.element('t7').x).toBe(200);
    expect(b.restored()).toBe(0);
    expect(storage.kept()).toEqual([]);
    expect(storage.getItem(foreign)).not.toBeNull();
  });

  it('drops entries older than a day', async () => {
    const storage = new MemoryStorage();
    const old = new FloorJournal({
      userId: USER,
      planId: 'p',
      storage,
      now: () => 0,
      tabId: 'old',
    });
    old.write([
      { intent: 1, writes: [{ kind: 'hall', id: 'widthCm', before: 2000, after: 2400 }] },
    ]);
    const fresh = new FloorJournal({ userId: USER, planId: 'p', storage, now: () => ENTRY_TTL_MS });
    expect(await fresh.collect()).toEqual([]);
    expect(storage.getItem(old.key)).toBeNull();
  });

  it('without Web Locks takes in only entries that have been silent for a minute', async () => {
    const storage = new MemoryStorage();
    let now = 1_000_000;
    const writer = new FloorJournal({
      userId: USER,
      planId: 'p',
      storage,
      now: () => now,
      tabId: 'w',
    });
    const action = {
      intent: 1,
      writes: [{ kind: 'hall' as const, id: 'widthCm' as const, before: 2000, after: 2400 }],
    };
    writer.write([action]);
    const reader = new FloorJournal({ userId: USER, planId: 'p', storage, now: () => now });
    now += SILENT_TAB_MS - 1;
    expect(await reader.collect()).toEqual([]);
    now += 1;
    expect(await reader.collect()).toEqual([action]);
    expect(storage.kept()).toEqual([]);
  });
});

describe('keeping edits must never break editing', () => {
  it('logs a full storage and carries on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const srv = server();
    const storage = new MemoryStorage();
    const a = await openTab(srv, 'a', { storage, browser: new Browser() });
    storage.failing = true;
    expect(() => drag(a.engine, 't7', 300)).not.toThrow();
    await a.engine.settled();
    expect(srv.element('t7').x).toBe(300);
    expect(warn).toHaveBeenCalled();
  });

  it('does not keep an entry over 256 KB', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = new MemoryStorage();
    const journal = new FloorJournal({ userId: USER, planId: 'p', storage });
    const text = 'x'.repeat(1000);
    journal.write(
      Array.from({ length: 300 }, (_, i) => ({
        intent: i,
        writes: [
          {
            kind: 'element' as const,
            id: `t${i}`,
            prop: 'text' as const,
            before: null,
            after: text,
          },
        ],
      })),
    );
    expect(storage.kept()).toEqual([]);
    expect(warn).toHaveBeenCalled();
  });

  it('forgets every kept edit on sign-out, and keeps nothing more after it', async () => {
    const srv = server();
    const storage = new MemoryStorage();
    storage.setItem('wp-floor:v1:u2:p:x', '{}');
    storage.setItem('wp-other', 'stays');
    const a = await openTab(srv, 'a', { storage, browser: new Browser() });
    a.cut();
    drag(a.engine, 't7', 300);
    clearJournals(storage);
    drag(a.engine, 't7', 400);
    expect([...storage.items.keys()]).toEqual(['wp-other']);
  });
});

describe('requests that outlive the page', () => {
  const reply = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  it('are asked for on every write of the plan, unless the body is too big for it', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => reply({}));
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('document', { cookie: '' });
    const adapter = weddingFloorAdapter('w', 'e', { versions: false });
    const element = { id: 't1', type: 'round' as const, x: 0, y: 0, w: 180, h: 180 };
    await adapter.createElement(element);
    await adapter.restoreElement('t1', 2);
    await adapter.moveElements([{ id: 't1', revision: 1, x: 5, y: 5 }]);
    await adapter.updatePlan(1, { widthCm: 2400 });
    await adapter.seating!.batch([{ guestId: 'g1', expect: null, to: null }], 3);
    await adapter.updateElement('t1', 1, { x: 9 });
    expect(fetcher.mock.calls.map(([, init]) => init.keepalive)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
    ]);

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
