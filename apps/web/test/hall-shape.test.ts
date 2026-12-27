/**
 * The shape of the hall in the browser: one undoable value of the plan that merges with the
 * other hall values, conflicts only with itself, and is drawn wherever the hall is.
 */
import type { PlanDto } from '@wp/core/contracts/floor';
import { outOfHall, type HallPart } from '@wp/core/floor';
import { planBox } from '@wp/core/print';
import { describe, expect, it } from 'vitest';
import { hallPath, hallShapeOf } from '../src/lib/floor/hall-outline.js';
import { quickStart } from '../src/lib/floor/quick-start.js';
import { contentBox, problemsOf } from '../src/lib/floor/scene.js';
import { element, server, tick, type Editor } from './floor-server.js';

const cut = (w: number, corner: 'nw' | 'ne' | 'se' | 'sw' = 'nw'): HallPart => ({
  kind: 'cut',
  corner,
  w,
  h: 300,
});
const ANNEX_LEFT: HallPart = { kind: 'annex', side: 'left', offset: 200, length: 400, depth: 300 };

async function pair() {
  const s = server();
  const me = s.editor('me');
  const them = s.editor('them');
  await me.engine.settled();
  return { s, me, them };
}

async function sync(...editors: Editor[]) {
  for (const who of editors) await who.engine.settled();
  for (const who of editors) await who.engine.poll();
  for (const who of editors) await who.engine.settled();
}

/** An edit of the dialog: built from the live list, `seen` is the list it started from. */
const editShape = (who: Editor, next: HallPart[], seen = who.engine.state.plan.parts) =>
  who.engine.updatePlan({ parts: next }, { parts: seen });

const partsOn = (who: Editor) => who.engine.state.plan.parts;

describe('hall shape in the editor', () => {
  it('is one undo step, undone and redone exactly', async () => {
    const { s, me } = await pair();
    editShape(me, [cut(300)]);
    await me.engine.settled();
    expect(s.plan().parts).toEqual([cut(300)]);
    expect(partsOn(me)).toEqual([cut(300)]);

    me.engine.undo();
    await me.engine.settled();
    expect(s.plan().parts).toEqual([]);
    expect(partsOn(me)).toEqual([]);

    me.engine.redo();
    await me.engine.settled();
    expect(s.plan().parts).toEqual([cut(300)]);
    expect(me.notices).toEqual([]);
  });

  it('turns edits of one field under one merge key into one step', async () => {
    const { s, me } = await pair();
    for (const w of [310, 320, 330]) {
      me.engine.updatePlan({ parts: [cut(w)] }, { parts: partsOn(me) }, { merge: 'parts:0.w' });
    }
    await me.engine.settled();
    expect(s.plan().parts).toEqual([cut(330)]);
    expect(s.log.filter((entry) => entry.key === 'hall.parts')).toHaveLength(1);

    me.engine.undo();
    await me.engine.settled();
    expect(s.plan().parts).toEqual([]);
    expect(me.engine.state.canUndo).toBe(false);
  });

  it('merges with a width a co-editor changed at the same time', async () => {
    const { s, me, them } = await pair();
    const seen = partsOn(me);
    them.engine.updatePlan({ widthCm: 2600 }, { widthCm: 2000 });
    await them.engine.settled();
    editShape(me, [cut(300)], seen);
    await sync(me, them);
    expect(s.plan()).toMatchObject({ widthCm: 2600, parts: [cut(300)] });
    expect(me.notices).toEqual([]);
    expect(partsOn(them)).toEqual([cut(300)]);
  });

  it('refuses the second of two shapes made at the same time, with a notice', async () => {
    const { s, me, them } = await pair();
    const seen = partsOn(me);
    editShape(them, [cut(250, 'se')]);
    await them.engine.settled();
    editShape(me, [cut(300)], seen);
    await sync(me, them);
    expect(s.plan().parts).toEqual([cut(250, 'se')]);
    expect(me.kinds()).toContain('plan_conflict');
    expect(partsOn(me)).toEqual([cut(250, 'se')]);
  });

  it('lets the next edit through after a co-editor changed the shape while the dialog was open', async () => {
    const { s, me, them } = await pair();
    editShape(me, [cut(300)]);
    await sync(me, them);
    // The field draft starts on the list as it is on screen now.
    const draftStart = partsOn(me);
    editShape(them, [...partsOn(them), ANNEX_LEFT]);
    await sync(them, me);
    // The dialog redraws from the live plan; the typed width was based on the older list.
    editShape(
      me,
      partsOn(me).map((p, i) => (i === 0 ? cut(400) : p)),
      draftStart,
    );
    await sync(me, them);
    expect(me.kinds()).toEqual(['plan_conflict']);
    expect(s.plan().parts).toEqual([cut(300), ANNEX_LEFT]);

    editShape(
      me,
      partsOn(me).map((p, i) => (i === 0 ? cut(400) : p)),
    );
    await sync(me, them);
    expect(s.plan().parts).toEqual([cut(400), ANNEX_LEFT]);
    expect(me.kinds()).toEqual(['plan_conflict']);
    expect(partsOn(them)).toEqual([cut(400), ANNEX_LEFT]);
  });

  it('adopts a version restored elsewhere and drops the undo it replaced', async () => {
    const { s, me, them } = await pair();
    editShape(me, [cut(300)]);
    await sync(me, them);
    // A restored version writes the whole hall, the old (empty) shape included.
    them.engine.updatePlan({ parts: [], widthCm: 1800 });
    await sync(them, me);
    expect(partsOn(me)).toEqual([]);
    expect(me.engine.state.plan.widthCm).toBe(1800);

    me.engine.undo();
    await sync(me, them);
    expect(s.plan().parts).toEqual([]);
    expect(s.plan().widthCm).toBe(1800);
  });

  it('keeps the plan object while the shape stays the same, so drawing caches hold', async () => {
    const { me } = await pair();
    editShape(me, [cut(300)]);
    await me.engine.settled();
    const shape = hallShapeOf(me.engine.state.plan);
    await me.engine.poll();
    await tick();
    expect(hallShapeOf(me.engine.state.plan)).toBe(shape);
  });
});

const plan = (parts: HallPart[], widthCm = 1200, heightCm = 800): PlanDto => ({
  id: 'p',
  eventId: 'e',
  widthCm,
  heightCm,
  gridCm: 20,
  parts,
  revision: 1,
  settingsRevision: 1,
});

describe('hall shape on screen and paper', () => {
  const L_SHAPE = [{ kind: 'cut', corner: 'ne', w: 400, h: 300 }] satisfies HallPart[];

  it('draws an L-shaped hall along its walls', () => {
    expect(hallPath(plan(L_SHAPE))).toBe('M 0 0 L 800 0 L 800 300 L 1200 300 L 1200 800 L 0 800 Z');
    expect(hallPath(plan([]))).toBe('M 0 0 L 1200 0 L 1200 800 L 0 800 Z');
  });

  it('marks a table standing in a cut as behind the wall', () => {
    const inCut = element('t1', { x: 1000, y: 150 });
    const inside = element('t2', { x: 400, y: 500 });
    const problems = problemsOf(plan(L_SHAPE), { t1: inCut, t2: inside });
    expect(problems.get('t1')).toBe('out');
    expect(problems.has('t2')).toBe(false);
  });

  it('fits a left annex into view without moving the tables', () => {
    const hall = plan([ANNEX_LEFT]);
    const table = element('t1', { x: 300, y: 400 });
    expect(contentBox(hall, { t1: table })).toEqual({ minX: -300, minY: 0, maxX: 1200, maxY: 800 });
    // Clockwise from the top left corner; the annex bulges out of the left wall.
    expect(hallPath(hall)).toBe(
      'M 0 0 L 1200 0 L 1200 800 L 0 800 L 0 600 L -300 600 L -300 200 L 0 200 Z',
    );
    expect(problemsOf(hall, { t1: table }).has('t1')).toBe(false);
  });

  it('sizes the printed plan by the outline, annex included', () => {
    const { widthCm, heightCm, parts } = plan([ANNEX_LEFT]);
    // As the print preview passes it (`planSize`): the plan's parts with its size.
    expect(planBox({ widthCm, heightCm, parts, elements: [] }).x).toBeLessThanOrEqual(-300);
    expect(planBox({ widthCm, heightCm, elements: [] }).x).toBeGreaterThan(-10);
  });
});

describe('quick start in a shaped hall', () => {
  const tablesOf = (result: ReturnType<typeof quickStart>) =>
    result.elements.filter((e) => e.type === 'round' || e.type === 'banquet');
  const placed = (draft: ReturnType<typeof quickStart>['elements'][number]) => ({
    type: draft.type,
    x: draft.x,
    y: draft.y,
    w: draft.w ?? 0,
    h: draft.h ?? 0,
    rotation: 0,
    seatCount: draft.seatCount ?? 0,
  });

  it.each([
    ['top left', { kind: 'cut', corner: 'nw', w: 900, h: 700 }],
    ['top right', { kind: 'cut', corner: 'ne', w: 900, h: 700 }],
    ['bottom left', { kind: 'cut', corner: 'sw', w: 900, h: 700 }],
  ] satisfies [string, HallPart][])('puts nothing in a %s cut', (_, part) => {
    const parts = [part];
    for (const kind of ['round', 'banquet'] as const) {
      const result = quickStart({
        kind,
        tables: 12,
        perTable: 10,
        hall: { widthCm: 2000, heightCm: 1500, parts },
        stageText: 'Stage',
      });
      const hall = { widthCm: result.widthCm, heightCm: result.heightCm, parts };
      expect(tablesOf(result)).toHaveLength(12);
      expect(result.tables).toBe(12);
      for (const draft of result.elements) expect(outOfHall(placed(draft), hall)).toEqual([]);
      expect(result.elements.some((e) => e.type === 'stage')).toBe(true);
    }
  });

  it('lays out a plain hall as before', () => {
    const plain = quickStart({
      kind: 'round',
      tables: 9,
      perTable: 10,
      hall: { widthCm: 2000, heightCm: 1500 },
    });
    const empty = quickStart({
      kind: 'round',
      tables: 9,
      perTable: 10,
      hall: { widthCm: 2000, heightCm: 1500, parts: [] },
    });
    expect(empty).toEqual(plain);
  });
});
