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

function open(refuse: () => boolean = () => false) {
  const saved: TemplateBody[] = [];
  const adapter = templateFloorAdapter(hall, {
    canWrite: true,
    save: async (body) => {
      if (refuse()) throw new ApiError('read_only', 403);
      // Whatever is sent has to pass the server's own contract.
      updateHallSchema.parse(body);
      saved.push(body);
    },
  });
  const engine = new FloorEngine(adapter, adapter.initial);
  engine.connect();
  return { engine, saved, last: () => saved[saved.length - 1]! };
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
});
