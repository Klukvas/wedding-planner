import { updateHallSchema, type HallDto } from '@wp/core/contracts/halls';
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
  const loseReply = { next: false };
  const adapter = templateFloorAdapter(remote.hall, {
    canWrite: true,
    onConflict: (theirs) => conflicts.push(theirs),
    save: async (body, revision) => {
      if (refuse()) throw new ApiError('read_only', 403);
      // Whatever is sent has to pass the server's own contract.
      updateHallSchema.parse(body);
      const reply = remote.write(body, revision);
      saved.push(body);
      if (loseReply.next) {
        loseReply.next = false;
        throw new ApiError('network', 0);
      }
      return reply;
    },
  });
  const engine = new FloorEngine(adapter, adapter.initial, { wait: async () => {} });
  engine.connect();
  return { engine, saved, remote, conflicts, loseReply, last: () => saved[saved.length - 1]! };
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
});
