import { updateHallSchema, type HallDto } from '@wp/core/contracts/halls';
import type { HallPart } from '@wp/core/floor';
import { describe, expect, it } from 'vitest';
import {
  templateFloorAdapter,
  type TemplateBody,
} from '../src/components/studio/halls/template-adapter.js';
import { ApiError } from '../src/lib/api/error.js';
import { addElement, copyElements, reshape } from '../src/lib/floor/element-actions.js';
import { FloorEngine } from '../src/lib/floor/engine.js';

const hall: HallDto = {
  id: 'hall-1',
  name: 'Hall',
  widthCm: 2000,
  heightCm: 1500,
  gridCm: 20,
  parts: [],
  tables: 1,
  seats: 8,
  revision: 3,
  updatedAt: '2027-01-01T00:00:00.000Z',
  elements: [
    {
      type: 'round',
      x: 400,
      y: 400,
      rotation: 0,
      w: 180,
      h: 180,
      shapeParams: {},
      seatCount: 8,
      tableLabel: '1',
      text: null,
      locked: false,
      zIndex: 1,
    },
  ],
};

const CUT: HallPart = { kind: 'cut', corner: 'ne', w: 300, h: 300 };
const ANNEX: HallPart = { kind: 'annex', side: 'left', offset: 200, length: 400, depth: 300 };

/** The server's side of the template: its revision rule, and what it holds. */
function server() {
  let stored: HallDto = structuredClone(hall);
  return {
    get hall() {
      return stored;
    },
    write(body: TemplateBody, revision: number) {
      if (revision !== stored.revision) {
        throw new ApiError('stale_version', 409, { hall: structuredClone(stored) });
      }
      stored = { ...stored, ...structuredClone(body), revision: stored.revision + 1 };
      return structuredClone(stored);
    },
  };
}

function open(refuse: () => boolean = () => false, remote = server()) {
  const saved: TemplateBody[] = [];
  const conflicts: HallDto[] = [];
  const dropped: number[] = [];
  const loseReply = {
    next: false,
    as: (): unknown => new ApiError('network', 0),
    thenDown: null as (() => unknown) | null,
  };
  /** While set, saves meet this and do not arrive. */
  const link: { down: (() => unknown) | null } = { down: null };
  const waiting: (() => void)[] = [];
  const recover = () => {
    link.down = null;
    for (const resolve of waiting.splice(0)) resolve();
  };
  const adapter = templateFloorAdapter(remote.hall, {
    canWrite: true,
    onConflict: (theirs) => {
      conflicts.push(theirs);
      dropped.push(engine.unsaved());
    },
    save: async (body, revision) => {
      if (link.down) throw link.down();
      if (refuse()) throw new ApiError('read_only', 403);
      // Whatever is sent has to pass the server's own contract.
      updateHallSchema.parse(body);
      const reply = remote.write(body, revision);
      saved.push(body);
      if (loseReply.next) {
        loseReply.next = false;
        link.down = loseReply.thenDown;
        throw loseReply.as();
      }
      return reply;
    },
  });
  const engine: FloorEngine = new FloorEngine(adapter, adapter.initial, {
    wait: () => (link.down ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve()),
  });
  engine.connect();
  const last = () => saved[saved.length - 1]!;
  return { engine, saved, remote, conflicts, dropped, loseReply, link, recover, last };
}

const tables = (engine: FloorEngine) => Object.values(engine.state.elements);

describe('hall template editor', () => {
  it('saves the whole hall after every kind of change', async () => {
    const { engine, last } = open();
    const [first] = tables(engine);

    const added = addElement(engine, 'banquet', { x: 900, y: 900 })!;
    await engine.settled();
    expect(last().elements.map((e) => e.type)).toEqual(['round', 'banquet']);

    reshape(engine, first!.id, { type: 'rect' });
    await engine.settled();
    expect(last().elements[0]).toMatchObject({ type: 'rect', tableLabel: '1' });

    copyElements(engine, [engine.state.elements[added]!]);
    engine.updatePlan({ widthCm: 2400 });
    await engine.settled();
    expect(last().elements).toHaveLength(3);
    expect(last().widthCm).toBe(2400);

    engine.change((doc) => {
      delete doc.elements[added];
    });
    await engine.settled();
    expect(last().elements).toHaveLength(2);

    engine.undo();
    await engine.settled();
    expect(last().elements).toHaveLength(3);
    expect(engine.state.pending).toBe(0);
    expect(engine.state.failed).toBe(false);
  });

  it('goes back to what was saved when a change is refused', async () => {
    let refusing = false;
    const { engine, saved } = open(() => refusing);
    addElement(engine, 'round', { x: 900, y: 900 });
    await engine.settled();

    refusing = true;
    addElement(engine, 'round', { x: 1200, y: 900 });
    addElement(engine, 'round', { x: 1500, y: 900 });
    await engine.settled();
    await engine.poll();

    expect(tables(engine)).toHaveLength(2);
    expect(engine.state.failed).toBe(true);
    expect(saved).toHaveLength(1);
  });

  it('sends each save with the revision the last one returned', async () => {
    const { engine, remote, conflicts } = open();
    for (const x of [900, 1200, 1500]) {
      addElement(engine, 'round', { x, y: 900 });
      await engine.settled();
    }
    expect(remote.hall.revision).toBe(6);
    expect(conflicts).toEqual([]);
  });

  it('does not write over a change made elsewhere, and hands over what is there now', async () => {
    const remote = server();
    const first = open(undefined, remote);
    const second = open(undefined, remote);
    addElement(first.engine, 'round', { x: 900, y: 900 });
    await first.engine.settled();

    addElement(second.engine, 'banquet', { x: 1200, y: 1200 });
    addElement(second.engine, 'banquet', { x: 1500, y: 1200 });
    await second.engine.settled();

    expect(remote.hall.elements.map((e) => e.type)).toEqual(['round', 'round']);
    expect(second.saved).toEqual([]);
    expect(second.conflicts).toHaveLength(1);
    expect(second.conflicts[0]).toMatchObject({ revision: 4 });
  });

  it('keeps the shape of the hall in every save', async () => {
    const remote = server();
    const { widthCm, heightCm, gridCm, elements } = hall;
    remote.write({ widthCm, heightCm, gridCm, parts: [CUT], elements }, hall.revision);
    const { engine, last } = open(undefined, remote);
    expect(engine.state.plan.parts).toEqual([CUT]);

    addElement(engine, 'round', { x: 900, y: 900 });
    await engine.settled();
    expect(last().parts).toEqual([CUT]);

    engine.updatePlan({ parts: [CUT, ANNEX] }, { parts: engine.state.plan.parts });
    await engine.settled();
    expect(remote.hall.parts).toEqual([CUT, ANNEX]);

    engine.undo();
    await engine.settled();
    expect(remote.hall.parts).toEqual([CUT]);
  });

  it('tells a shape saved elsewhere from its own', async () => {
    const remote = server();
    const first = open(undefined, remote);
    const second = open(undefined, remote);
    first.engine.updatePlan({ parts: [CUT] });
    await first.engine.settled();

    // The same shape is no conflict; another one is, even with nothing else changed.
    second.engine.updatePlan({ parts: [{ ...CUT, w: 250 }] });
    await second.engine.settled();
    expect(remote.hall.parts).toEqual([CUT]);
    expect(second.conflicts).toHaveLength(1);
    expect(second.conflicts[0]!.parts).toEqual([CUT]);
  });

  it('knows its own shape after a lost reply', async () => {
    const { engine, remote, conflicts, loseReply } = open();
    loseReply.next = true;
    engine.updatePlan({ parts: [CUT] });
    await engine.settled();
    addElement(engine, 'round', { x: 1200, y: 900 });
    await engine.settled();
    expect(conflicts).toEqual([]);
    expect(remote.hall.parts).toEqual([CUT]);
    expect(remote.hall.elements).toHaveLength(2);
  });

  it('is not alarmed when its own save arrived and only the reply was lost', async () => {
    const { engine, remote, conflicts, loseReply } = open();
    loseReply.next = true;
    addElement(engine, 'round', { x: 900, y: 900 });
    await engine.settled();
    addElement(engine, 'round', { x: 1200, y: 900 });
    await engine.settled();
    expect(conflicts).toEqual([]);
    expect(remote.hall.elements).toHaveLength(3);
  });

  const spin = async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it.each([
    ['no network', () => new ApiError('network', 0), 'offline'],
    ['a 502', () => new ApiError('internal_error', 502), 'server'],
    ['a timeout', () => new DOMException('', 'TimeoutError'), 'server'],
    ['429', () => new ApiError('rate_limited', 429, { retryAfter: 1 }), 'busy'],
    ['an ended session', () => new ApiError('unauthenticated', 401), 'signed_out'],
  ])('keeps the edits through %s, with a banner that stays', async (_, error, link) => {
    const hallEditor = open();
    hallEditor.link.down = error;
    addElement(hallEditor.engine, 'round', { x: 900, y: 900 });
    await spin();
    const shown: string[] = [];
    hallEditor.engine.store.subscribe((s) => shown.push(s.link));
    addElement(hallEditor.engine, 'round', { x: 1200, y: 900 });
    for (let i = 0; i < 3; i += 1) {
      await hallEditor.engine.poll();
      await spin();
    }
    expect(new Set(shown)).toEqual(new Set([link]));
    expect(hallEditor.engine.state.pending).toBe(2);
    expect(await hallEditor.engine.whenSaved()).toBe(false);

    hallEditor.recover();
    await hallEditor.engine.settled();
    expect(hallEditor.engine.state).toMatchObject({ link: 'ok', pending: 0, failed: false });
    expect(hallEditor.remote.hall.elements).toHaveLength(3);
    expect(hallEditor.conflicts).toEqual([]);
  });

  it('counts every edit it has to drop when a colleague saved meanwhile', async () => {
    const remote = server();
    const mine = open(undefined, remote);
    const theirs = open(undefined, remote);
    mine.link.down = () => new ApiError('network', 0);
    const added = addElement(mine.engine, 'round', { x: 900, y: 900 })!;
    await spin();
    reshape(mine.engine, added, { seatCount: 6 });
    mine.engine.undo();
    addElement(mine.engine, 'round', { x: 1200, y: 900 });
    theirs.engine.updatePlan({ widthCm: 2400 });
    await theirs.engine.settled();

    mine.recover();
    await mine.engine.settled();
    expect(mine.dropped).toEqual([4]);
    expect(remote.hall.elements).toHaveLength(1);
  });

  it.each([
    ['network', () => new ApiError('network', 0)],
    ['502', () => new ApiError('internal_error', 502)],
  ])('knows its own save after a %s lost the reply and the link stayed down', async (_, as) => {
    const hallEditor = open();
    hallEditor.loseReply.next = true;
    hallEditor.loseReply.as = as;
    hallEditor.loseReply.thenDown = () => new ApiError('network', 0);
    addElement(hallEditor.engine, 'round', { x: 900, y: 900 });
    await spin();
    hallEditor.engine.updatePlan({ widthCm: 2400 });
    await spin();
    hallEditor.recover();
    await hallEditor.engine.settled();
    expect(hallEditor.conflicts).toEqual([]);
    expect(hallEditor.remote.hall.elements).toHaveLength(2);
    expect(hallEditor.remote.hall.widthCm).toBe(2400);
  });

  it.each([
    ['gone', () => new ApiError('not_found', 404), 'no_access'],
    ['view only', () => new ApiError('read_only', 403), 'ok'],
  ])('stops editing a hall that is %s, and says so', async (_, error, link) => {
    const hallEditor = open();
    const kinds: string[] = [];
    hallEditor.engine.subscribeNotices((n) => kinds.push(n.kind));
    hallEditor.link.down = error;
    addElement(hallEditor.engine, 'round', { x: 900, y: 900 });
    await hallEditor.engine.settled();
    await spin();
    expect(kinds).toEqual(['error']);
    expect(hallEditor.engine.state).toMatchObject({ link, canWrite: false, pending: 0 });
  });
});
