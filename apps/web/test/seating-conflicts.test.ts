/** No own edit may disappear without a notice: co-editing, lost connections, leaving, undo. */
import type { ElementDto, FloorPayloadDto, PlanDto } from '@wp/core/contracts/floor';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/api/error.js';
import type { ElementPatch, FloorAdapter } from '../src/lib/floor/adapter.js';
import { FloorEngine, type Notice } from '../src/lib/floor/engine.js';
import { nameFont } from '../src/lib/floor/view.js';

const table = (id: string, x: number): ElementDto => ({
  id,
  type: 'round',
  x,
  y: 500,
  rotation: 0,
  w: 180,
  h: 180,
  shapeParams: {},
  seatCount: 10,
  tableLabel: id.replace('t', ''),
  text: null,
  locked: false,
  zIndex: 0,
  revision: 1,
  deleted: false,
});

/** One server, any number of editors, each with its own connection that can be cut. */
function server() {
  let revision = 1;
  let plan: PlanDto = {
    id: 'p',
    eventId: 'e',
    widthCm: 2000,
    heightCm: 1500,
    gridCm: 20,
    parts: [],
    revision: 1,
    settingsRevision: 1,
  };
  const elements = new Map<string, ElementDto>([
    ['t7', table('t7', 200)],
    ['t8', table('t8', 600)],
  ]);

  const editor = () => {
    let online = true;
    /** While set, requests wait here: a slow link. */
    let held: Promise<void> | null = null;
    let release = () => {};
    const calls: string[] = [];
    const reconnect: (() => void)[] = [];
    const net = async () => {
      if (held) await held;
      if (!online) throw new ApiError('network', 0);
    };
    const save = (element: ElementDto) => {
      const previousRevision = revision;
      const next = { ...element, revision: ++revision };
      elements.set(next.id, next);
      return { revision, previousRevision, element: { ...next }, assignments: [] };
    };
    const fresh = (id: string, ifMatch: number) => {
      const element = elements.get(id)!;
      if (element.revision !== ifMatch || element.deleted) {
        throw new ApiError('stale_version', 409, { element: { ...element } });
      }
      return element;
    };
    const payload = (): FloorPayloadDto => ({
      plan: { ...plan, revision },
      elements: [...elements.values()].filter((e) => !e.deleted).map((e) => ({ ...e })),
      guests: [],
      households: [],
      assignments: [],
      rules: [],
      limits: {
        maxTables: null,
        tables: 2,
        readOnlyElementIds: [],
        seatingRules: true,
        autoseat: true,
      },
      canWrite: true,
    });
    const unused = async (): Promise<never> => {
      throw new Error('unused');
    };
    const adapter: FloorAdapter = {
      load: async () => payload(),
      ensure: async () => payload(),
      changes: async (since) => {
        await net();
        return {
          revision,
          plan: { ...plan, revision },
          elements: [...elements.values()].filter((e) => e.revision > since).map((e) => ({ ...e })),
          assignments: [],
          rules: [],
          declinedSeated: [],
        };
      },
      createElement: unused,
      updateElement: async (id, ifMatch, patch: ElementPatch) => {
        await net();
        calls.push(`update ${id} ${Object.keys(patch).join()}`);
        return save({ ...fresh(id, ifMatch), ...(patch as Partial<ElementDto>) });
      },
      removeElement: async (id, ifMatch) => {
        await net();
        return save({ ...fresh(id, ifMatch), deleted: true });
      },
      restoreElement: unused,
      moveElements: async (moves) => {
        await net();
        const stale = moves.filter((m) => elements.get(m.id)!.revision !== m.revision);
        if (stale.length) {
          throw new ApiError('stale_version', 409, {
            elements: stale.map((m) => ({ ...elements.get(m.id)! })),
          });
        }
        const previousRevision = revision++;
        const moved = moves.map(({ id, revision: _, ...position }) => {
          const element = { ...elements.get(id)!, ...position, revision };
          elements.set(id, element);
          return { ...element };
        });
        return { revision, previousRevision, elements: moved };
      },
      updatePlan: async (ifMatch, patch) => {
        await net();
        if (ifMatch !== plan.settingsRevision) {
          throw new ApiError('stale_version', 409, { plan: { ...plan } });
        }
        const previousRevision = revision++;
        plan = { ...plan, ...(patch as Partial<PlanDto>), settingsRevision: revision, revision };
        return { previousRevision, plan: { ...plan }, outOfHall: [] };
      },
    };
    const engine = new FloorEngine(adapter, payload(), {
      isOnline: () => online,
      wait: () => new Promise((resolve) => reconnect.push(resolve)),
    });
    const notices: Notice[] = [];
    // "remote" only repaints; the others are what the person is told.
    engine.subscribeNotices((n) => n.kind !== 'remote' && notices.push(n));
    return {
      engine,
      calls,
      notices,
      kinds: () => notices.map((n) => n.kind),
      offline: () => (online = false),
      online: () => {
        online = true;
        for (const resolve of reconnect.splice(0)) resolve();
      },
      hold: () => (held = new Promise((resolve) => (release = resolve))),
      release: () => {
        held = null;
        release();
      },
    };
  };
  return { editor, element: (id: string) => elements.get(id)!, plan: () => plan };
}

type Editor = ReturnType<ReturnType<typeof server>['editor']>;

const set = (who: Editor, id: string, values: Partial<ElementDto>) =>
  who.engine.change((doc) => {
    Object.assign(doc.elements[id]!, values);
  });
const shown = (who: Editor, id: string) => who.engine.state.elements[id];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the same element edited while offline', () => {
  it.each(['the retry', 'the poll'])(
    'says the change was not applied when %s comes first',
    async (first) => {
      const s = server();
      const me = s.editor();
      const partner = s.editor();
      me.offline();
      set(me, 't7', { x: 300 });
      await tick();
      set(partner, 't7', { x: 900 });
      await partner.engine.settled();
      if (first === 'the poll') {
        me.online();
        await me.engine.poll();
      } else me.online();
      await me.engine.settled();
      await me.engine.poll();
      expect(s.element('t7').x).toBe(900);
      expect(shown(me, 't7')!.x).toBe(900);
      expect(me.kinds()).toEqual(['conflict']);
      expect(me.engine.state.canUndo).toBe(false);
    },
  );

  it('does not mix two moves into a place neither chose', async () => {
    const s = server();
    const me = s.editor();
    const partner = s.editor();
    me.offline();
    set(me, 't7', { y: 700 });
    await tick();
    set(partner, 't7', { x: 900 });
    await partner.engine.settled();
    me.online();
    await me.engine.settled();
    expect(s.element('t7')).toMatchObject({ x: 900, y: 500 });
    expect(shown(me, 't7')).toMatchObject({ x: 900, y: 500 });
    expect(me.kinds()).toEqual(['conflict']);
  });

  it('keeps both changes when they touch different properties', async () => {
    const s = server();
    const me = s.editor();
    const partner = s.editor();
    me.offline();
    set(me, 't7', { x: 300 });
    await tick();
    set(partner, 't7', { tableLabel: 'VIP' });
    await partner.engine.settled();
    me.online();
    await me.engine.settled();
    expect(s.element('t7')).toMatchObject({ x: 300, tableLabel: 'VIP' });
    expect(shown(me, 't7')).toMatchObject({ x: 300, tableLabel: 'VIP' });
    expect(me.notices).toEqual([]);
  });

  it('gives way on the table they moved and still moves the rest of the group', async () => {
    const s = server();
    const me = s.editor();
    const partner = s.editor();
    me.offline();
    me.engine.change((doc) => {
      doc.elements.t7!.x = 300;
      doc.elements.t8!.x = 700;
    });
    await tick();
    set(partner, 't7', { x: 900 });
    await partner.engine.settled();
    me.online();
    await me.engine.settled();
    expect([s.element('t7').x, s.element('t8').x]).toEqual([900, 700]);
    expect([shown(me, 't7')!.x, shown(me, 't8')!.x]).toEqual([900, 700]);
    expect(me.kinds()).toEqual(['conflict']);
  });

  it('says so about the hall size too', async () => {
    const s = server();
    const me = s.editor();
    const partner = s.editor();
    me.offline();
    me.engine.updatePlan({ widthCm: 3000 });
    await tick();
    partner.engine.updatePlan({ widthCm: 2500 });
    await partner.engine.settled();
    me.online();
    await me.engine.poll();
    await me.engine.settled();
    expect(s.plan().widthCm).toBe(2500);
    expect(me.engine.state.plan.widthCm).toBe(2500);
    expect(me.kinds()).toEqual(['plan_conflict']);
  });
});

describe('leaving while changes are on their way', () => {
  it('still sends the second move of a table on a slow link', async () => {
    const s = server();
    const me = s.editor();
    const disconnect = me.engine.connect();
    me.hold();
    set(me, 't7', { x: 300 });
    set(me, 't7', { x: 400 });
    disconnect();
    me.release();
    await me.engine.settled();
    expect(s.element('t7').x).toBe(400);
    expect(me.engine.state.pending).toBe(0);
  });

  it('delivers after the connection returns, even once the editor was left', async () => {
    const s = server();
    const me = s.editor();
    const disconnect = me.engine.connect();
    me.offline();
    set(me, 't7', { x: 300 });
    disconnect();
    await tick();
    me.online();
    await me.engine.settled();
    expect(s.element('t7').x).toBe(300);
  });
});

describe('a drag that a partner overtakes', () => {
  it('leaves their position and says so', async () => {
    const s = server();
    const me = s.editor();
    const partner = s.editor();
    const picked = shown(me, 't7')!;
    set(partner, 't7', { x: 900 });
    await partner.engine.settled();
    await me.engine.poll();
    me.engine.commitGesture([picked], [{ ...picked, x: 250 }], ['x', 'y']);
    await me.engine.settled();
    expect(s.element('t7').x).toBe(900);
    expect(me.kinds()).toEqual(['conflict']);
  });

  it('applies the drag beside their other changes', async () => {
    const s = server();
    const me = s.editor();
    const partner = s.editor();
    const picked = shown(me, 't7')!;
    set(partner, 't7', { seatCount: 8 });
    await partner.engine.settled();
    await me.engine.poll();
    me.engine.commitGesture([picked], [{ ...picked, x: 250 }], ['x', 'y']);
    await me.engine.settled();
    expect(s.element('t7')).toMatchObject({ x: 250, seatCount: 8 });
    expect(me.notices).toEqual([]);
  });
});

describe('the hall size', () => {
  it('can be undone and redone', async () => {
    const s = server();
    const me = s.editor();
    me.engine.updatePlan({ widthCm: 3000 });
    await me.engine.settled();
    expect(me.engine.state.canUndo).toBe(true);
    me.engine.undo();
    await me.engine.settled();
    expect(s.plan().widthCm).toBe(2000);
    expect(me.engine.state.plan.widthCm).toBe(2000);
    me.engine.redo();
    await me.engine.settled();
    expect(s.plan().widthCm).toBe(3000);
  });
});

describe('readable names', () => {
  it('draws them at 9 px on screen or more, or not at all', () => {
    for (let scale = 0.04; scale <= 4; scale *= 1.03) {
      const size = nameFont(scale);
      if (size !== null) expect(size * scale).toBeGreaterThanOrEqual(9);
    }
    expect(nameFont(0.318)).toBeNull();
    expect(nameFont(0.6)! * 0.6).toBeGreaterThanOrEqual(9);
  });
});
