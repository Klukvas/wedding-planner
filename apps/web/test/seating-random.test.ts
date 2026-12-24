/**
 * Two editors doing random things to one plan over links that are cut, slowed and lose replies.
 * Whatever the order: nobody overwrites what they did not see, no edit disappears without a
 * notice, undo never reverts the other one, and both end on the server's plan.
 */
import { describe, expect, it } from 'vitest';
import {
  copyElements,
  newElement,
  nudge,
  rename,
  removeElements,
  reshape,
  rotateElements,
  toggleLock,
} from '../src/lib/floor/element-actions.js';
import { placeGuests, seatsNow, unseat } from '../src/lib/floor/seating-actions.js';
import { element, FAULTS, GUESTS, server, tick, type Editor, type Server } from './floor-server.js';

/** A small seeded generator: a failing run can be repeated exactly. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  const one = <T>(list: readonly T[]): T => list[below(list.length)]!;
  return { next, below, one };
}

type Random = ReturnType<typeof random>;

/** Something a person meant to happen. */
interface Intention {
  who: string;
  key: string;
  before: unknown;
  after: unknown;
  undo: boolean;
  /** Position in the server's log and in the person's notices when it was made. */
  at: number;
  heard: number;
}

/** What an action aims at; what follows from it elsewhere is not the person's intention. */
type Aim = (key: string) => boolean;

function act(
  s: Server,
  who: Editor,
  intentions: Intention[],
  aim: Aim,
  run: () => void,
  undo = false,
) {
  const before = who.shown();
  const at = s.log.length;
  const heard = who.notices.length;
  run();
  const after = who.shown();
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (!aim(key) || before.get(key) === after.get(key)) continue;
    intentions.push({
      who: who.name,
      key,
      before: before.get(key),
      after: after.get(key),
      undo,
      at,
      heard,
    });
  }
}

const of =
  (id: string, ...fields: string[]): Aim =>
  (key) =>
    fields.some((field) => key === `${id}.${field}`);
const seatKeys: Aim = (key) => key.endsWith('.seat');

/** Something picked up or half typed: applied later, to what was seen when it started. */
type Held = Map<string, () => void>;

/** A server or a way to it that misbehaves for a while. */
function trouble(r: Random, who: Editor) {
  const applied = r.next() < 0.5;
  const fault = r.one([FAULTS.s500, FAULTS.s502, FAULTS.s503, FAULTS.s504]);
  switch (r.below(6)) {
    case 0:
      return who.fail(fault, { applied, times: 1 + r.below(4) });
    case 1:
      return who.fail(FAULTS.busy);
    case 2:
      return who.fail(FAULTS.timeout, { applied });
    case 3:
      return who.fail(FAULTS.signedOut);
    case 4:
      return void who.down(fault);
    default:
      return who.up();
  }
}

function step(
  r: Random,
  s: Server,
  who: Editor,
  intentions: Intention[],
  held: Held,
  faulty: boolean,
) {
  const { engine } = who;
  if (faulty) {
    // Time passes, so that the pause a 429 asks for comes to an end.
    who.later(2000);
    if (r.next() < 0.12) return trouble(r, who);
  }
  const tables = Object.keys(engine.state.elements).sort();
  const id = tables.length ? r.one(tables) : null;
  const table = id ? engine.state.elements[id]! : null;
  const guest = r.one(GUESTS);
  const run = (aim: Aim, edit: () => void, undo?: boolean) =>
    act(s, who, intentions, aim, edit, undo);

  // Picking up and putting down are weighted so that they often straddle the other's changes.
  switch (Math.min(r.below(30), 24)) {
    case 0: {
      if (!table) return;
      const x = 100 * (1 + r.below(8));
      return run(of(table.id, 'position'), () =>
        engine.commitGesture([table], [{ ...table, x }], ['x', 'y']),
      );
    }
    case 1: {
      if (!table) return;
      const dx = r.one([-1, 1]);
      return run(of(table.id, 'position'), () => nudge(engine, [table.id], dx, 0));
    }
    case 2: {
      if (!table) return;
      const value = String(r.below(30));
      return run(of(table.id, 'tableLabel'), () => rename(engine, table, value));
    }
    case 3: {
      if (!table) return;
      const seatCount = 4 + r.below(7);
      return run(of(table.id, 'seatCount'), () =>
        reshape(engine, table.id, { seatCount }, { merge: 'seats' }),
      );
    }
    case 4: {
      if (!table || table.type !== 'rect') return;
      const w = 200 + 20 * r.below(8);
      return run(of(table.id, 'w', 'seatCount'), () =>
        reshape(engine, table.id, { w }, { seen: table }),
      );
    }
    case 5: {
      if (!table) return;
      return run(of(table.id, 'rotation'), () => rotateElements(engine, [table.id], 45));
    }
    case 6: {
      if (!table) return;
      return run(of(table.id, 'locked'), () => toggleLock(engine, [table.id]));
    }
    case 7: {
      if (!table || tables.length < 3) return;
      return run(of(table.id, 'exists'), () => void removeElements(engine, [table.id]));
    }
    case 8: {
      if (tables.length > 5) return;
      const made = newElement(engine.state.elements, 'round', { x: 100 * r.below(9), y: 900 }, 20);
      return run(of(made.id, 'exists'), () => {
        engine.change((doc) => {
          doc.elements[made.id] = made;
        });
      });
    }
    case 9: {
      if (!table || tables.length > 5) return;
      return run(
        (key) => key.endsWith('.exists'),
        () => void copyElements(engine, [table]),
      );
    }
    case 10: {
      if (!table) return;
      const seatIndex = r.below(Math.max(1, table.seatCount));
      const seen = seatsNow(engine.state, [guest]);
      return run(seatKeys, () => {
        placeGuests(engine, [guest], { elementId: table.id, seatIndex }, seen);
      });
    }
    case 11:
      return run(seatKeys, () => unseat(engine, [guest]));
    case 12: {
      const widthCm = 2000 + 100 * r.below(6);
      return run(
        (key) => key === 'hall.widthCm',
        () => engine.updatePlan({ widthCm }),
      );
    }
    case 13:
      return run(
        () => true,
        () => engine.undo(),
        true,
      );
    case 14:
      return run(
        () => true,
        () => engine.redo(),
        true,
      );
    case 15:
      return r.next() < 0.5 ? who.offline() : who.online();
    case 16:
      return r.next() < 0.5 ? who.hold() : who.release();
    case 17:
      return void who.loseNextReply();
    case 18:
    case 19:
    case 20: {
      // The table everybody is busy with, to make two hands on one thing likely.
      const table = engine.state.elements.t7;
      if (!table) return;
      // A drag, or a name being typed: the value they start from is the one of this moment.
      const typed = r.next() < 0.5;
      const x = 100 * (1 + r.below(8));
      const value = String(r.below(30));
      const key = `${table.id}.${typed ? 'tableLabel' : 'position'}`;
      const before = who.shown().get(key);
      const after = typed ? value : `${x},${table.y}`;
      held.set(who.name, () => {
        // Nothing is asked for if the screen already shows it.
        if (before !== after && who.shown().get(key) !== after) {
          const at = { at: s.log.length, heard: who.notices.length };
          intentions.push({ who: who.name, key, before, after, undo: false, ...at });
        }
        if (typed) rename(engine, table, value);
        else engine.commitGesture([table], [{ ...table, x }], ['x', 'y']);
      });
      return;
    }
    case 21:
    case 22: {
      const drop = held.get(who.name);
      held.delete(who.name);
      return drop?.();
    }
    default:
      // A poll, often enough that each sees the other's changes while holding something.
      return void engine.poll();
  }
}

/** Every accepted change has to be what its author asked for, on the value the author saw. */
function overwrites(s: Server, intentions: Intention[]): string[] {
  const writer = new Map<string, string>();
  const wrong: string[] = [];
  for (const change of s.log) {
    // A table that goes or comes back takes its properties with it: `exists` speaks for them.
    const along =
      !change.key.endsWith('.seat') &&
      !change.key.endsWith('.exists') &&
      (change.before === undefined || change.after === undefined);
    if (along) continue;
    // So does a table take its guests when it goes, shrinks or returns.
    const table = String(change.before ?? change.after).split(':')[0];
    const moved =
      change.key.endsWith('.seat') &&
      s.log.some(
        (other) =>
          other.request === change.request &&
          (other.key === `${table}.exists` || other.key === `${table}.seatCount`),
      );
    if (moved) {
      writer.set(change.key, change.by);
      continue;
    }
    const mine = intentions.filter((i) => i.who === change.by && i.key === change.key);
    // Consequences of another change (guests of a removed table, a clamped count) are not asked for.
    if (mine.length) {
      const seen = mine.some((i) => i.before === change.before);
      const asked = mine.some((i) => i.after === change.after);
      if (asked && !seen) wrong.push(`${change.by} blind ${describeChange(change)}`);
      const onlyUndo = mine.filter((i) => i.after === change.after).every((i) => i.undo);
      const theirs = writer.get(change.key);
      // Both asked for this very value and only theirs arrived: a lost reply looks the same, so
      // the author takes it for their own.
      const alike =
        mine.some((i) => !i.undo && i.after === change.before) &&
        !s.log.some((o) => o.by === change.by && o.key === change.key && o.after === change.before);
      if (asked && onlyUndo && !alike && theirs && theirs !== change.by) {
        wrong.push(`${change.by} undid ${theirs}: ${describeChange(change)}`);
      }
    }
    writer.set(change.key, change.by);
  }
  return wrong;
}

const describeChange = (c: { key: string; before: unknown; after: unknown }) =>
  `${c.key} ${String(c.before)} -> ${String(c.after)}`;

const COVERS: Record<string, (key: string, guestIds: string[], elementId: string) => boolean> = {
  conflict: (key, _, elementId) => key.startsWith(`${elementId}.`),
  seats_conflict: (key, guestIds) => guestIds.some((id) => key === `${id}.seat`),
  plan_conflict: (key) => key.startsWith('hall.'),
  replay_conflict: () => true,
};

/** Last wishes that neither came about nor were answered. */
function lost(s: Server, initial: Map<string, unknown>, who: Editor, intentions: Intention[]) {
  const mine = intentions.filter((i) => i.who === who.name);
  const last = new Map(mine.map((i) => [i.key, i]));
  return [...last.values()].flatMap((wish) => {
    let value = initial.get(wish.key);
    for (const change of s.log.slice(0, wish.at)) {
      if (change.key === wish.key) value = change.after;
    }
    const reached =
      value === wish.after ||
      s.log.slice(wish.at).some((c) => c.key === wish.key && c.after === wish.after);
    if (reached) return [];
    const id = wish.key.split('.')[0]!;
    // Removing the table afterwards was their own wish too.
    const gone = last.get(`${id}.exists`);
    if (gone && gone.after === undefined && gone.at >= wish.at) return [];
    const answered = who.notices.slice(wish.heard).some((notice) => {
      const guestIds = notice.kind === 'seats_conflict' ? notice.guestIds : [];
      const elementId = notice.kind === 'conflict' ? notice.element.id : '';
      return COVERS[notice.kind]?.(wish.key, guestIds, elementId);
    });
    return answered
      ? []
      : [`${who.name} lost ${describeChange(wish)}${wish.undo ? ' (undo)' : ''}`];
  });
}

async function scenario(seed: number, faulty: boolean) {
  const r = random(seed);
  const s = server([
    element('t7'),
    element('t8', { x: 600 }),
    element('t9', { x: 1200, type: 'rect', w: 200, h: 100, seatCount: 6 }),
  ]);
  const initial = s.values();
  const editors = [s.editor('ann'), s.editor('bob')];
  const intentions: Intention[] = [];
  const held: Held = new Map();

  for (let i = 0; i < 120; i += 1) {
    step(r, s, r.one(editors), intentions, held, faulty);
    // Now and then requests get as far as the link lets them.
    if (r.next() < 0.35) await tick();
  }
  for (const who of editors) {
    who.pass();
    who.up();
    who.online();
    who.release();
    who.later(60_000);
  }
  for (const who of [...editors, ...editors]) {
    await who.engine.settled();
    await who.engine.poll();
  }
  return { s, initial, editors, intentions };
}

const SEEDS = Array.from({ length: 120 }, (_, i) => i + 1);

describe('two editors at random', () => {
  it.each([
    ['cut and slow links', false],
    ['5xx bursts, 429, timeouts, lost replies and ended sessions', true],
  ])(
    'never overwrite unseen, never lose an edit in silence and converge: %s',
    { timeout: 90_000 },
    async (_, faulty) => {
      const failures: string[] = [];
      let accepted = 0;
      let refused = 0;
      for (const seed of SEEDS) {
        const { s, initial, editors, intentions } = await scenario(seed, faulty);
        accepted += s.log.length;
        const server = Object.fromEntries(s.values());
        const found = [
          ...overwrites(s, intentions),
          ...editors.flatMap((who) => lost(s, initial, who, intentions)),
          ...editors.flatMap((who) => (who.kinds().includes('error') ? [`${who.name} error`] : [])),
        ];
        for (const who of editors) {
          refused += who.notices.length;
          expect(who.engine.state.pending, `seed ${seed}`).toBe(0);
          expect(who.engine.state.link, `seed ${seed}`).toBe('ok');
          expect(Object.fromEntries(who.shown()), `seed ${seed}, ${who.name}`).toEqual(server);
        }
        failures.push(...found.map((text) => `seed ${seed}: ${text}`));
      }
      expect(failures).toEqual([]);
      // The run did exercise both outcomes.
      expect(accepted).toBeGreaterThan(SEEDS.length * 10);
      expect(refused).toBeGreaterThan(SEEDS.length);
    },
  );
});
