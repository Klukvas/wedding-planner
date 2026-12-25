/**
 * The matrix of docs/plan/evidence/P2-ui-dev.md: every way an edit is made against every way it
 * can meet trouble. An edit is applied, merged or refused with a notice, and undo takes back
 * exactly that edit.
 */
import { maxSeats } from '@wp/core/floor';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api/error.js';
import {
  align,
  copyElements,
  newElement,
  nudge,
  rename,
  removeElements,
  reshape,
  rotateElements,
  toggleLock,
} from '../src/lib/floor/element-actions.js';
import type { Notice } from '../src/lib/floor/engine.js';
import { placeGuests, seatsNow, unseat } from '../src/lib/floor/seating-actions.js';
import { element, server, tick, type Editor, type Server } from './floor-server.js';

const scene = () =>
  server([
    element('t7'),
    element('t8', { x: 600, y: 700 }),
    element('t9', { x: 1200, type: 'rect', w: 200, h: 100, seatCount: 6 }),
  ]);

interface Edit {
  name: string;
  /** Seats that exist before the edit. */
  seated?: Record<string, number>;
  /**
   * Returns what applies the edit. Whatever is read outside of it is what the person saw when
   * they started to type, drag or choose.
   */
  start: (me: Editor) => () => unknown;
  /** A co-editor changes the same property. */
  partner: (them: Editor) => unknown;
  key: string;
  notice: Notice['kind'];
  /** A click or a key press: on a plan already up to date it is simply a new edit. */
  instant?: boolean;
  /** What a co-editor can still do to the same property afterwards, if not the above. */
  later?: ((them: Editor) => unknown) | null;
  /** A yes-or-no: their change may be exactly the one an undo asked for. */
  flag?: boolean;
}

const picked = (who: Editor, id: string) => who.engine.state.elements[id]!;
const drag = (id: string, x: number) => (who: Editor) => {
  const from = picked(who, id);
  return () => who.engine.commitGesture([from], [{ ...from, x }], ['x', 'y']);
};
const handle = (id: string, size: { w?: number; rotation?: number }) => (who: Editor) => {
  const from = picked(who, id);
  return () =>
    who.engine.commitGesture(
      [from],
      [{ ...from, ...size }],
      size.rotation === undefined ? ['w', 'h', 'seatCount'] : ['rotation'],
    );
};
const width = (w: number) => (who: Editor) => {
  const seen = picked(who, 't9');
  return () => reshape(who.engine, 't9', { w }, { seen });
};
const number = (value: string) => (who: Editor) => {
  const seen = picked(who, 't7');
  return () => rename(who.engine, seen, value);
};
const hallWidth = (widthCm: number) => (who: Editor) => {
  const seen = who.engine.state.plan;
  return () => who.engine.updatePlan({ widthCm }, { widthCm: seen.widthCm });
};
const hallShape = (w: number) => (who: Editor) => {
  // The dialog edits the live list; `seen` is the list on screen when the edit began.
  const seen = who.engine.state.plan.parts;
  return () =>
    who.engine.updatePlan({ parts: [{ kind: 'cut', corner: 'nw', w, h: 300 }] }, { parts: seen });
};
const seats = (seatCount: number) => (who: Editor) => () =>
  reshape(who.engine, 't7', { seatCount }, { merge: 'seats' });
const ends = (who: Editor) => () => {
  const { seatCount, shapeParams } = picked(who, 't9');
  reshape(who.engine, 't9', { shapeParams: { ends: !(shapeParams.ends ?? false) }, seatCount });
};
const sit = (guest: string, seatIndex: number) => (who: Editor) => {
  const seen = seatsNow(who.engine.state, [guest]);
  return () => placeGuests(who.engine, [guest], { elementId: 't7', seatIndex }, seen);
};
const leaveSeat = (guest: string) => (who: Editor) => {
  const seen = seatsNow(who.engine.state, [guest]);
  return () => unseat(who.engine, [guest], seen);
};

const EDITS: Edit[] = [
  {
    name: 'drag',
    start: drag('t7', 300),
    partner: (them) => drag('t7', 900)(them)(),
    key: 't7.position',
    notice: 'conflict',
  },
  {
    name: 'resize handle',
    start: handle('t9', { w: 260 }),
    partner: (them) => handle('t9', { w: 320 })(them)(),
    key: 't9.w',
    notice: 'conflict',
  },
  {
    name: 'rotate handle',
    start: handle('t9', { rotation: 30 }),
    partner: (them) => rotateElements(them.engine, ['t9'], 90),
    key: 't9.rotation',
    notice: 'conflict',
  },
  {
    name: 'rotate button',
    instant: true,
    start: (me) => () => rotateElements(me.engine, ['t9'], 45),
    partner: (them) => rotateElements(them.engine, ['t9'], 90),
    key: 't9.rotation',
    notice: 'conflict',
  },
  {
    name: 'typed size',
    start: width(260),
    partner: (them) => width(320)(them)(),
    key: 't9.w',
    notice: 'conflict',
  },
  {
    name: 'typed table number',
    start: number('12'),
    partner: (them) => number('99')(them)(),
    key: 't7.tableLabel',
    notice: 'conflict',
  },
  {
    name: 'typed hall width',
    start: hallWidth(3000),
    partner: (them) => them.engine.updatePlan({ widthCm: 2500 }),
    key: 'hall.widthCm',
    notice: 'plan_conflict',
  },
  {
    name: 'hall shape',
    start: hallShape(400),
    partner: (them) => hallShape(250)(them)(),
    key: 'hall.parts',
    notice: 'plan_conflict',
  },
  {
    name: 'grid select',
    instant: true,
    start: (me) => () => me.engine.updatePlan({ gridCm: 10 }),
    partner: (them) => them.engine.updatePlan({ gridCm: 25 }),
    key: 'hall.gridCm',
    notice: 'plan_conflict',
  },
  {
    name: 'shape select',
    instant: true,
    start: (me) => () => reshape(me.engine, 't9', { type: 'banquet' }),
    partner: (them) => reshape(them.engine, 't9', { type: 'round' }),
    key: 't9.type',
    notice: 'conflict',
  },
  {
    name: 'seats stepper',
    instant: true,
    start: seats(9),
    partner: (them) => seats(7)(them)(),
    key: 't7.seatCount',
    notice: 'conflict',
  },
  {
    name: 'ends checkbox',
    flag: true,
    instant: true,
    start: ends,
    partner: (them) => ends(them)(),
    key: 't9.ends',
    // Both ticked it: the plan is what either wanted.
    notice: 'conflict',
  },
  {
    name: 'keyboard nudge',
    instant: true,
    start: (me) => () => nudge(me.engine, ['t7'], 1, 0),
    partner: (them) => drag('t7', 900)(them)(),
    key: 't7.position',
    notice: 'conflict',
  },
  {
    name: 'align',
    instant: true,
    start: (me) => () => align(me.engine, ['t7', 't8'], 'left'),
    partner: (them) => drag('t8', 900)(them)(),
    key: 't8.position',
    notice: 'conflict',
  },
  {
    name: 'lock',
    flag: true,
    instant: true,
    later: (them) => toggleLock(them.engine, ['t7']),
    start: (me) => () => toggleLock(me.engine, ['t7']),
    partner: (them) => removeElements(them.engine, ['t7']),
    key: 't7.locked',
    notice: 'conflict',
  },
  {
    name: 'delete',
    instant: true,
    // Nothing is left for them to change.
    later: null,
    start: (me) => () => removeElements(me.engine, ['t7']),
    partner: (them) => number('99')(them)(),
    key: 't7.exists',
    notice: 'conflict',
  },
  {
    name: 'seat',
    start: sit('g1', 0),
    partner: (them) => sit('g1', 4)(them)(),
    key: 'g1.seat',
    notice: 'seats_conflict',
  },
  {
    name: 'swap',
    instant: true,
    seated: { g1: 0, g2: 1 },
    start: sit('g1', 1),
    partner: (them) => sit('g2', 5)(them)(),
    key: 'g2.seat',
    notice: 'seats_conflict',
  },
  {
    name: 'unseat',
    seated: { g1: 0 },
    start: leaveSeat('g1'),
    partner: (them) => sit('g1', 5)(them)(),
    key: 'g1.seat',
    notice: 'seats_conflict',
  },
];

/** Both editors on the same plan, everything confirmed. */
async function pair(edit?: Edit) {
  const s = scene();
  const me = s.editor('me');
  for (const [guest, seatIndex] of Object.entries(edit?.seated ?? {})) sit(guest, seatIndex)(me)();
  await me.engine.settled();
  me.engine.forgetHistory();
  return { s, me, them: s.editor('them') };
}

async function sync(...editors: Editor[]) {
  for (const who of editors) await who.engine.settled();
  for (const who of editors) await who.engine.poll();
  for (const who of editors) await who.engine.settled();
}

const same = (s: Server, who: Editor) =>
  expect(Object.fromEntries(who.shown())).toEqual(Object.fromEntries(s.values()));

describe.each(EDITS)('$name', (edit) => {
  const at = (s: Server) => s.values().get(edit.key);

  it('is applied and undone exactly', async () => {
    const { s, me } = await pair(edit);
    const before = Object.fromEntries(s.values());
    edit.start(me)();
    await me.engine.settled();
    expect(at(s)).not.toEqual(before[edit.key]);
    me.engine.undo();
    await me.engine.settled();
    expect(Object.fromEntries(s.values())).toEqual(before);
    same(s, me);
    expect(me.notices).toEqual([]);
  });

  it('gives way to a change made before it and already on the screen', async () => {
    const { s, me, them } = await pair(edit);
    const apply = edit.start(me);
    edit.partner(them);
    await them.engine.settled();
    const theirs = at(s);
    await me.engine.poll();
    apply();
    await sync(me, them);
    // A drag, a typed value or a carried guest holds on to what it was taken from.
    if (!edit.instant) {
      expect(at(s)).toEqual(theirs);
      expect(me.kinds()).toContain(edit.notice);
    }
    same(s, me);
    same(s, them);
  });

  it('gives way to a change made before it and not yet polled', async () => {
    const { s, me, them } = await pair(edit);
    edit.partner(them);
    await them.engine.settled();
    const theirs = at(s);
    edit.start(me)();
    await sync(me, them);
    expect(at(s)).toEqual(theirs);
    if (!edit.flag) expect(me.kinds()).toContain(edit.notice);
    same(s, me);
    same(s, them);
  });

  it.each(['while offline', 'on a slow link', 'with the reply lost'])(
    'gives way to a change made %s',
    async (trouble) => {
      const { s, me, them } = await pair(edit);
      const apply = edit.start(me);
      if (trouble === 'while offline') me.offline();
      else if (trouble === 'on a slow link') me.hold();
      else me.loseNextReply();
      apply();
      if (trouble !== 'with the reply lost') await tick();
      else await me.engine.settled();
      edit.partner(them);
      await them.engine.settled();
      const theirs = at(s);
      me.online();
      me.release();
      await sync(me, them);
      expect(at(s)).toEqual(theirs);
      if (trouble !== 'with the reply lost' && !edit.flag) {
        expect(me.kinds()).toContain(edit.notice);
      } else if (trouble === 'with the reply lost') {
        // Ours had arrived: theirs came after it and saw it.
        expect(me.kinds()).toEqual([]);
      }
      same(s, me);
      same(s, them);
    },
  );

  it('is delivered after an offline spell, and after the editor was left', async () => {
    const { s, me } = await pair(edit);
    const before = at(s);
    const disconnect = me.engine.connect();
    me.offline();
    edit.start(me)();
    disconnect();
    await tick();
    expect(me.engine.state.pending).toBeGreaterThan(0);
    me.online();
    await me.engine.settled();
    expect(at(s)).not.toEqual(before);
    expect(me.notices).toEqual([]);
  });

  it('is taken back with a notice when the server refuses it', async () => {
    const { s, me } = await pair(edit);
    const before = Object.fromEntries(s.values());
    const refusal = () => Promise.reject(new ApiError('plan_limit_reached', 409));
    const { adapter } = me.engine;
    for (const method of [
      'updateElement',
      'removeElement',
      'moveElements',
      'updatePlan',
    ] as const) {
      vi.spyOn(adapter, method).mockImplementation(refusal);
    }
    vi.spyOn(adapter.seating!, 'batch').mockImplementation(refusal);
    edit.start(me)();
    await me.engine.settled();
    expect(Object.fromEntries(s.values())).toEqual(before);
    same(s, me);
    expect(me.kinds()).toContain('error');
    expect(me.engine.state.canUndo).toBe(false);
  });

  const later = edit.later === undefined ? edit.partner : edit.later;
  it.skipIf(!later).each(['polled', 'not polled'])(
    'is not undone over a later change, %s',
    async (seen) => {
      const { s, me, them } = await pair(edit);
      edit.start(me)();
      await me.engine.settled();
      await them.engine.poll();
      later!(them);
      await them.engine.settled();
      const theirs = Object.fromEntries(s.values());
      if (seen === 'polled') await me.engine.poll();
      me.engine.undo();
      await sync(me, them);
      const after = Object.fromEntries(s.values());
      // Their change stands, whatever else of ours could still be taken back.
      expect(after[edit.key]).toEqual(theirs[edit.key]);
      if (seen === 'not polled' && !edit.flag) {
        expect(me.kinds()).toContain('replay_conflict');
      }
      same(s, me);
      same(s, them);
    },
  );
});

describe('adding, pasting and duplicating', () => {
  const add = (who: Editor) => {
    const table = newElement(who.engine.state.elements, 'round', { x: 1600, y: 900 }, 20);
    who.engine.change((doc) => {
      doc.elements[table.id] = table;
    });
    return table.id;
  };

  const copy = (who: Editor) => copyElements(who.engine, [picked(who, 't7')])![0]!;
  const ways = [
    ['added', 'offline', add],
    ['added', 'with the reply lost', add],
    ['pasted or duplicated', 'offline', copy],
    ['pasted or duplicated', 'with the reply lost', copy],
  ] as const;

  it.each(ways)('a table %s %s arrives once', async (_, trouble, make) => {
    const { s, me } = await pair();
    if (trouble === 'offline') me.offline();
    else me.loseNextReply();
    const id = make(me);
    await tick();
    me.online();
    await me.engine.settled();
    expect(s.element(id)).toMatchObject({ deleted: false });
    expect(s.values().get(`${id}.position`)).toEqual(me.shown().get(`${id}.position`));
    me.engine.undo();
    await me.engine.settled();
    expect(s.element(id).deleted).toBe(true);
    me.engine.redo();
    await me.engine.settled();
    expect(s.element(id).deleted).toBe(false);
    expect(me.notices).toEqual([]);
  });

  it('keeps a copy that a co-editor has since changed', async () => {
    const { s, me, them } = await pair();
    const [copy] = copyElements(me.engine, [picked(me, 't7')])!;
    await me.engine.settled();
    await them.engine.poll();
    drag(copy!, 1500)(them)();
    await them.engine.settled();
    me.engine.undo();
    await sync(me, them);
    expect(s.element(copy!)).toMatchObject({ x: 1500, deleted: false });
    expect(me.kinds()).toEqual(['replay_conflict']);
  });

  it('does not unseat guests a co-editor put at the new table', async () => {
    const { s, me, them } = await pair();
    const id = add(me);
    await me.engine.settled();
    await them.engine.poll();
    placeGuests(them.engine, ['g1'], { elementId: id, seatIndex: 0 });
    await them.engine.settled();
    me.engine.undo();
    await sync(me, them);
    expect(s.seat('g1')).toEqual({ elementId: id, seatIndex: 0 });
    expect(me.kinds()).toEqual(['replay_conflict']);
  });
});

describe('a delete', () => {
  it('that is refused leaves no undo behind, and never reverts an earlier move', async () => {
    const { s, me, them } = await pair();
    drag('t8', 1000)(me)();
    await me.engine.settled();
    await them.engine.poll();
    number('99')(them)();
    await them.engine.settled();
    const { intent } = removeElements(me.engine, ['t7']);
    await me.engine.settled();
    expect(s.element('t7')).toMatchObject({ deleted: false, tableLabel: '99' });
    expect(me.notices).toEqual([expect.objectContaining({ kind: 'conflict', intent })]);
    // The button on the toast that announced the delete.
    me.engine.undo(intent!);
    await me.engine.settled();
    expect(s.element('t8').x).toBe(1000);
    expect(me.kinds()).toEqual(['conflict', 'replay_conflict']);
  });

  it('can still be undone from its toast after other edits', async () => {
    const { s, me } = await pair();
    const { intent } = removeElements(me.engine, ['t7']);
    drag('t8', 1000)(me)();
    me.engine.undo(intent!);
    await me.engine.settled();
    expect(s.element('t7').deleted).toBe(false);
    expect(s.element('t8').x).toBe(1000);
  });
});

describe('the seats of a reshaped table', () => {
  const banquet = () => server([element('b1', { type: 'banquet', w: 540, h: 120, seatCount: 11 })]);
  const toggle = (who: Editor) => {
    const { shapeParams, seatCount } = picked(who, 'b1');
    reshape(who.engine, 'b1', { shapeParams: { ends: !(shapeParams.ends ?? false) }, seatCount });
  };

  it('are the count on the screen, after the toggle and after its undo', async () => {
    const s = banquet();
    const me = s.editor('me');
    toggle(me);
    await me.engine.settled();
    expect(s.element('b1').seatCount).toBe(picked(me, 'b1').seatCount);
    expect(s.element('b1').seatCount).toBe(11);
    me.engine.undo();
    await me.engine.settled();
    expect(s.element('b1').seatCount).toBe(11);
  });

  it('keep a co-editor’s count', async () => {
    const s = banquet();
    const me = s.editor('me');
    const them = s.editor('them');
    reshape(them.engine, 'b1', { seatCount: 9 });
    await them.engine.settled();
    toggle(me);
    await sync(me, them);
    expect(s.element('b1')).toMatchObject({ seatCount: 9, shapeParams: { ends: true } });
    expect(me.notices).toEqual([]);
    expect(s.element('b1').seatCount).toBeLessThanOrEqual(maxSeats(s.element('b1')));
  });
});

describe('a refusal by the server', () => {
  it('takes the edit back, says why and leaves nothing to undo', async () => {
    const { s, me } = await pair();
    vi.spyOn(me.engine.adapter, 'updateElement').mockRejectedValueOnce(
      new ApiError('plan_limit_reached', 409),
    );
    drag('t7', 300)(me)();
    await me.engine.settled();
    expect(me.kinds()).toEqual(['error']);
    expect(me.engine.state.canUndo).toBe(false);
    expect(s.element('t7').x).toBe(200);
  });
});

describe('an autoseat proposal', () => {
  const propose = async (who: Editor) => who.engine.adapter.seating!.autoseat(false);

  it('is applied as one step and undone as one', async () => {
    const { s, me } = await pair();
    const proposal = await propose(me);
    me.engine.applyProposal(proposal.ops, proposal.revision);
    await me.engine.settled();
    expect(s.seat('g3')).not.toBeNull();
    me.engine.undo();
    await me.engine.settled();
    expect([s.seat('g1'), s.seat('g2'), s.seat('g3')]).toEqual([null, null, null]);
  });

  it('is refused whole when the plan has changed since', async () => {
    const { s, me, them } = await pair();
    const proposal = await propose(me);
    drag('t7', 900)(them)();
    await them.engine.settled();
    me.engine.applyProposal(proposal.ops, proposal.revision);
    await sync(me, them);
    expect(s.seat('g1')).toBeNull();
    expect(me.kinds()).toEqual(['seats_conflict']);
  });
});

describe('releasing the seats of guests who declined', () => {
  it('is not taken back by the undo of an earlier seating', async () => {
    const { s, me } = await pair();
    sit('g1', 0)(me)();
    await me.engine.settled();
    s.decline('g1');
    await me.engine.releaseDeclined();
    expect(s.seat('g1')).toBeNull();
    me.engine.undo();
    await me.engine.settled();
    expect(s.seat('g1')).toBeNull();
    same(s, me);
  });

  it('says so when it cannot be done, and changes nothing', async () => {
    const { s, me } = await pair();
    sit('g1', 0)(me)();
    await me.engine.settled();
    s.decline('g1');
    me.offline();
    await me.engine.releaseDeclined();
    me.online();
    await me.engine.settled();
    expect(s.seat('g1')).toEqual({ elementId: 't7', seatIndex: 0 });
    expect(me.kinds()).toHaveLength(1);
  });
});

describe('a restored version', () => {
  it('refuses the co-editor’s unsent change of the same thing and tells them', async () => {
    const { s, me, them } = await pair();
    them.offline();
    drag('t7', 900)(them)();
    await tick();
    // The restore arrives as a change of the server like any other.
    drag('t7', 400)(me)();
    await me.engine.settled();
    await me.engine.reload();
    me.engine.forgetHistory();
    them.online();
    await sync(them, me);
    expect(s.element('t7').x).toBe(400);
    expect(them.kinds()).toEqual(['conflict']);
    expect(me.engine.state.canUndo).toBe(false);
  });
});

describe('a seating rule', () => {
  const body = { type: 'apart' as const, members: [{ guestId: 'g1' }, { guestId: 'g2' }] };

  it('is not saved over a change made while it was being edited', async () => {
    const s = scene();
    const me = s.editor('me');
    await me.engine.saveRule(body);
    const revision = me.engine.state.rules.r1!.revision;
    const them = s.editor('them');
    await them.engine.saveRule({ ...body, type: 'together' }, 'r1');
    await me.engine.reload();
    expect(await me.engine.saveRule(body, 'r1', revision)).toBe(false);
    expect(s.rule('r1')!.type).toBe('together');
    expect(me.kinds()).toEqual(['rules_conflict']);
  });

  it('does not come back after a co-editor removed it', async () => {
    const s = scene();
    const me = s.editor('me');
    expect(await me.engine.saveRule(body, 'gone', 1)).toBe(false);
    expect(me.kinds()).toEqual(['rules_conflict']);
  });
});

describe('closing the tab', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('warns while anything is unsent, the editor left or not', async () => {
    const listening = new Set<unknown>();
    vi.stubGlobal('window', {
      addEventListener: (_: string, listener: unknown) => listening.add(listener),
      removeEventListener: (_: string, listener: unknown) => listening.delete(listener),
    });
    const { me } = await pair();
    const disconnect = me.engine.connect();
    me.offline();
    drag('t7', 300)(me)();
    disconnect();
    await tick();
    expect(listening.size).toBe(1);
    me.online();
    await me.engine.settled();
    expect(listening.size).toBe(0);
  });
});
