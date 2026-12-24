import { describe, expect, it } from 'vitest';
import { localSeats } from '../src/floor/index.js';
import {
  apartPairs,
  autoseat,
  evaluateRules,
  invertSeatChanges,
  pickSeats,
  seatingCounters,
  toSeatChanges,
  type AutoseatGuest,
  type AutoseatInput,
  type AutoseatTable,
  type Placement,
  type Rule,
} from '../src/seating/index.js';

const guest = (id: string, householdId: string, more: Partial<AutoseatGuest> = {}) => ({
  id,
  householdId,
  ageGroup: 'adult' as const,
  ...more,
});

const family = (householdId: string, size: number, more: Partial<AutoseatGuest> = {}) =>
  Array.from({ length: size }, (_, i) => guest(`${householdId}-${i}`, householdId, more));

const round = (
  id: string,
  seatCount: number,
  more: Partial<AutoseatTable> = {},
): AutoseatTable => ({
  id,
  label: id.slice(1),
  seats: localSeats({ type: 'round', w: 200, h: 200, seatCount }),
  ...more,
});

const run = (input: Partial<AutoseatInput> & Pick<AutoseatInput, 'tables' | 'guests'>) =>
  autoseat({ rules: [], placements: [], ...input });

const tableOf = (placements: readonly Placement[]) =>
  new Map(placements.map((p) => [p.guestId, p.elementId]));

const apart = (id: string, ...members: Rule['members']): Rule => ({ id, type: 'apart', members });
const together = (id: string, ...members: Rule['members']): Rule => ({
  id,
  type: 'together',
  members,
});

describe('picking seats', () => {
  it('keeps a group on neighbouring chairs', () => {
    const { seats } = round('t1', 8);
    expect(pickSeats(seats, new Set(), 3)).toEqual([0, 1, 2]);
    expect(pickSeats(seats, new Set([2]), 3)).toEqual([0, 1, 7]);
    expect(pickSeats(seats, new Set([0, 1, 2]), 2)).toEqual([3, 4]);
    // Next to the relative already sitting at 5.
    expect(pickSeats(seats, new Set([5]), 2, [seats[5]!])).toEqual([3, 4]);
    expect(pickSeats(seats, new Set([0, 1, 2, 3, 4, 5, 6]), 2)).toBeNull();
    expect(pickSeats(seats, new Set(), 0)).toEqual([]);
  });
});

describe('rules', () => {
  const guests = [...family('a', 2), ...family('b', 2), ...family('c', 1)];
  const seat = (guestId: string, elementId: string, seatIndex = 0) => ({
    guestId,
    elementId,
    seatIndex,
  });

  it('flags apart members at one table, with their seats', () => {
    const rules = [apart('r', { householdId: 'a' }, { householdId: 'b' })];
    const found = evaluateRules(rules, guests, [
      seat('a-0', 't1'),
      seat('a-1', 't1', 1),
      seat('b-0', 't2'),
      seat('b-1', 't1', 2),
    ]);
    expect(found).toEqual([
      {
        ruleId: 'r',
        type: 'apart',
        guestIds: ['a-0', 'a-1', 'b-1'],
        seats: [seat('a-0', 't1'), seat('a-1', 't1', 1), seat('b-1', 't1', 2)],
      },
    ]);
    expect(evaluateRules(rules, guests, [seat('a-0', 't1'), seat('a-1', 't1', 1)])).toEqual([]);
  });

  it('flags together members on two tables and ignores declined seats', () => {
    const rules = [together('r', { guestId: 'a-0' }, { guestId: 'c-0' })];
    const split = [seat('a-0', 't1'), seat('c-0', 't2')];
    expect(evaluateRules(rules, guests, split).map((v) => v.guestIds)).toEqual([['a-0', 'c-0']]);
    expect(evaluateRules(rules, guests, [seat('a-0', 't1')])).toEqual([]);
    expect(evaluateRules(rules, guests, split, new Set(['c-0']))).toEqual([]);
  });

  it('separates a named guest from the rest of their own family', () => {
    const rules = [apart('r', { householdId: 'a' }, { guestId: 'a-1' })];
    expect([...apartPairs(rules, guests).get('a-1')!]).toEqual(['a-0']);
  });
});

describe('autoseat', () => {
  it('seats families together and fills started tables first', () => {
    const guests = [...family('a', 4), ...family('b', 3), ...family('c', 3), ...family('d', 2)];
    const result = run({ tables: [round('t1', 6), round('t2', 6)], guests });
    expect(result.unseated).toEqual([]);
    expect(result.unmet).toEqual([]);
    const at = tableOf(result.placements);
    for (const household of ['a', 'b', 'c', 'd']) {
      expect(
        new Set(guests.filter((g) => g.householdId === household).map((g) => at.get(g.id))).size,
      ).toBe(1);
    }
  });

  it('puts people of one group together', () => {
    const guests = [
      ...family('a', 2, { group: 'work' }),
      ...family('b', 2, { group: 'school' }),
      ...family('c', 2, { group: 'work' }),
      ...family('d', 2, { group: 'school' }),
    ];
    const at = tableOf(run({ tables: [round('t1', 4), round('t2', 4)], guests }).placements);
    expect(at.get('a-0')).toBe(at.get('c-0'));
    expect(at.get('b-0')).toBe(at.get('d-0'));
  });

  it('seats together rules at one table', () => {
    const guests = [...family('a', 2), ...family('b', 2), ...family('c', 4)];
    const result = run({
      tables: [round('t1', 4), round('t2', 8)],
      guests,
      rules: [together('r', { householdId: 'a' }, { guestId: 'b-0' })],
    });
    const at = tableOf(result.placements);
    expect(new Set(['a-0', 'a-1', 'b-0', 'b-1'].map((id) => at.get(id))).size).toBe(1);
    expect(result.unmet).toEqual([]);
  });

  it('splits what cannot sit together and says so', () => {
    const rules = [together('r', { householdId: 'a' }, { householdId: 'b' })];
    const result = run({
      tables: [round('t1', 4), round('t2', 4)],
      guests: [...family('a', 3), ...family('b', 3)],
      rules,
    });
    expect(result.placements).toHaveLength(6);
    expect(result.unmet.map((u) => u.kind)).toEqual(['together']);

    const big = run({ tables: [round('t1', 4), round('t2', 4)], guests: family('a', 6) });
    expect(big.placements).toHaveLength(6);
    expect(big.unmet).toEqual([
      { kind: 'household', householdId: 'a', guestIds: expect.arrayContaining(['a-0', 'a-5']) },
    ]);
  });

  it('never moves seated guests or touches locked tables unless asked', () => {
    const guests = [...family('a', 2), ...family('b', 2), ...family('c', 2)];
    const placements = [
      { guestId: 'a-0', elementId: 't1', seatIndex: 3 },
      { guestId: 'b-0', elementId: 't2', seatIndex: 0 },
      { guestId: 'b-1', elementId: 't2', seatIndex: 1 },
    ];
    const tables = [round('t1', 4), round('t2', 4, { locked: true }), round('t3', 4)];
    const result = run({ tables, guests, placements });
    expect(result.placements.map((p) => p.guestId).sort()).toEqual(['a-1', 'c-0', 'c-1']);
    expect(result.placements.every((p) => p.elementId !== 't2')).toBe(true);
    // The rest of family a joins the one already seated.
    expect(tableOf(result.placements).get('a-1')).toBe('t1');

    const again = run({ tables, guests, placements, reseat: true });
    expect(again.placements.every((p) => p.elementId !== 't2')).toBe(true);
    expect(again.placements.some((p) => p.guestId.startsWith('b-'))).toBe(false);
    expect(again.removed).toEqual([]);
  });

  it('skips declined guests and leaves their seats alone', () => {
    const guests = [...family('a', 2), guest('x', 'x', { declined: true })];
    const placements = [{ guestId: 'x', elementId: 't1', seatIndex: 0 }];
    const result = run({ tables: [round('t1', 2), round('t2', 2)], guests, placements });
    expect([...tableOf(result.placements)]).toEqual([
      ['a-0', 't2'],
      ['a-1', 't2'],
    ]);
    expect(run({ tables: [round('t1', 4)], guests, placements, reseat: true }).removed).toEqual([]);
  });

  it('keeps children with an adult of their family', () => {
    const guests = [
      guest('mum', 'f'),
      guest('dad', 'f'),
      ...['k1', 'k2', 'k3', 'k4'].map((id) => guest(id, 'f', { ageGroup: 'child' })),
    ];
    const result = run({ tables: [round('t1', 3), round('t2', 3)], guests });
    expect(result.unseated).toEqual([]);
    const at = tableOf(result.placements);
    expect(at.get('mum')).not.toBe(at.get('dad'));

    const tight = run({
      tables: [round('t1', 2), round('t2', 2), round('t3', 2)],
      guests: guests.filter((g) => g.id !== 'dad'),
    });
    expect(tight.unseated.length).toBeGreaterThan(0);
    expect(tight.unseated.every((u) => u.reason === 'child_without_adult')).toBe(true);
    const seated = tableOf(tight.placements);
    for (const id of seated.keys()) expect(seated.get(id)).toBe(seated.get('mum'));
  });

  it('explains impossible constraints and a full hall', () => {
    const three = [...family('a', 1), ...family('b', 1), ...family('c', 1)];
    const everyoneApart = apart(
      'r',
      { householdId: 'a' },
      { householdId: 'b' },
      { householdId: 'c' },
    );
    const result = run({
      tables: [round('t1', 4), round('t2', 4)],
      guests: three,
      rules: [everyoneApart],
    });
    expect(result.placements).toHaveLength(2);
    expect(result.unseated).toEqual([{ guestId: expect.any(String), reason: 'apart_rule' }]);

    const full = run({ tables: [round('t1', 2)], guests: family('a', 3) });
    expect(full.unseated).toEqual([{ guestId: expect.any(String), reason: 'no_free_seats' }]);
    expect(run({ tables: [], guests: three }).unseated).toHaveLength(3);
  });

  it('rearranges earlier families when that lets the last one in', () => {
    const guests = [...family('a', 3), ...family('b', 3), ...family('c', 2), ...family('d', 2)];
    const result = run({
      tables: [round('t1', 5), round('t2', 5)],
      guests,
      rules: [apart('r', { householdId: 'c' }, { householdId: 'd' })],
    });
    expect(result.unseated).toEqual([]);
    expect(result.unmet).toEqual([]);
  });
});

/** mulberry32, so failures can be replayed by seed. */
function random(seed: number) {
  let state = seed;
  return (max: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}

function scenario(seed: number): AutoseatInput {
  const next = random(seed);
  const households = 4 + next(30);
  const guests = Array.from({ length: households }, (_, h) =>
    Array.from({ length: 1 + next(6) }, (_, i) =>
      guest(`h${h}-${i}`, `h${h}`, {
        ageGroup: i > 1 && next(3) === 0 ? 'child' : 'adult',
        group: ['', 'work', 'school', 'family'][next(4)],
        side: ['partner1', 'partner2'][next(2)],
        declined: next(10) === 0,
      }),
    ),
  ).flat();
  const tables = Array.from({ length: 2 + next(12) }, (_, i) =>
    round(`t${i + 1}`, 2 + next(9), { locked: next(10) === 0 }),
  );
  const member = () =>
    next(2)
      ? { householdId: `h${next(households)}` }
      : { guestId: guests[next(guests.length)]!.id };
  const rules = Array.from({ length: next(8) }, (_, i) =>
    (next(2) ? apart : together)(`r${i}`, member(), member()),
  );
  const placements: Placement[] = [];
  for (const g of guests) {
    if (next(8) > 0) continue;
    const t = tables[next(tables.length)]!;
    const seatIndex = next(t.seats.length);
    if (placements.some((p) => p.elementId === t.id && p.seatIndex === seatIndex)) continue;
    placements.push({ guestId: g.id, elementId: t.id, seatIndex });
  }
  return { tables, guests, rules, placements, reseat: next(2) === 0 };
}

describe('autoseat properties', () => {
  it('never double seats, breaks apart, moves what it must not, or orphans a child', () => {
    for (let seed = 1; seed <= 600; seed += 1) {
      const input = scenario(seed);
      const result = autoseat(input);
      const context = `seed ${seed}`;
      const tables = new Map(input.tables.map((t) => [t.id, t]));
      const guests = new Map(input.guests.map((g) => [g.id, g]));
      const final = new Map(input.placements.map((p) => [p.guestId, p]));
      for (const id of result.removed) final.delete(id);
      for (const p of result.placements) final.set(p.guestId, p);

      const seats = [...final.values()].map((p) => `${p.elementId}:${p.seatIndex}`);
      expect(new Set(seats).size, context).toBe(seats.length);

      const changed = new Set([...result.placements.map((p) => p.guestId), ...result.removed]);
      for (const p of result.placements) {
        const t = tables.get(p.elementId)!;
        expect(t.locked, context).toBeFalsy();
        expect(p.seatIndex, context).toBeLessThan(t.seats.length);
        expect(guests.get(p.guestId)!.declined, context).toBe(false);
      }
      for (const p of input.placements) {
        const fixed =
          !input.reseat || tables.get(p.elementId)!.locked || guests.get(p.guestId)!.declined;
        if (fixed) expect(changed.has(p.guestId), context).toBe(false);
      }

      const pairs = apartPairs(
        input.rules,
        input.guests.filter((g) => !g.declined),
      );
      for (const p of result.placements) {
        for (const enemy of pairs.get(p.guestId) ?? []) {
          expect(final.get(enemy)?.elementId, context).not.toBe(p.elementId);
        }
      }

      for (const g of input.guests) {
        if (g.declined || final.has(g.id)) continue;
        expect(
          result.unseated.map((u) => u.guestId),
          context,
        ).toContain(g.id);
      }

      for (const p of result.placements) {
        const g = guests.get(p.guestId)!;
        if (g.ageGroup !== 'child') continue;
        const adults = input.guests.filter(
          (a) => a.householdId === g.householdId && a.ageGroup === 'adult' && !a.declined,
        );
        if (adults.length === 0) continue;
        expect(
          adults.some((a) => final.get(a.id)?.elementId === p.elementId),
          context,
        ).toBe(true);
      }
    }
    // Hundreds of scenarios: far slower than a unit test on a loaded machine.
  }, 60_000);

  it('gives the same proposal whatever the input order', () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const input = scenario(seed);
      const shuffled = {
        ...input,
        guests: [...input.guests].reverse(),
        tables: [...input.tables].reverse(),
        placements: [...input.placements].reverse(),
      };
      const sorted = (r: ReturnType<typeof autoseat>) =>
        [...r.placements].sort((a, b) => (a.guestId < b.guestId ? -1 : 1));
      expect(sorted(autoseat(shuffled))).toEqual(sorted(autoseat(input)));
    }
  });

  it('seats 400 guests at 40 tables in under 200 ms', () => {
    const next = random(7);
    const guests: AutoseatGuest[] = [];
    for (let h = 0; guests.length < 400; h += 1) {
      const size = Math.min(1 + next(5), 400 - guests.length);
      guests.push(...family(`h${h}`, size, { group: `g${next(6)}` }));
    }
    const tables = Array.from({ length: 40 }, (_, i) => round(`t${i + 1}`, 10));
    const rules = Array.from({ length: 20 }, (_, i) =>
      (i % 2 ? apart : together)(
        `r${i}`,
        { householdId: `h${i * 4}` },
        { householdId: `h${i * 4 + 1}` },
      ),
    );
    const started = performance.now();
    const result = run({ tables, guests, rules });
    const took = performance.now() - started;
    console.info(`autoseat 400/40: ${took.toFixed(1)} ms, ${result.unseated.length} unseated`);
    expect(took).toBeLessThan(200);
    expect(result.placements.length).toBe(400);
  });
});

describe('seat history', () => {
  it('turns a batch into its inverse', () => {
    const a = { elementId: 't1', seatIndex: 0 };
    const b = { elementId: 't2', seatIndex: 1 };
    const ops = [{ guestId: 'g', expect: a, to: b }];
    expect(invertSeatChanges(toSeatChanges(ops))).toEqual([{ guestId: 'g', expect: b, to: a }]);
  });
});

describe('seating counters', () => {
  it('counts free seats, the unseated, declined and displaced', () => {
    expect(
      seatingCounters({
        elements: [{ seatCount: 4 }, { seatCount: 6, deleted: true }],
        guests: [
          { id: 'a', rsvp: 'attending' },
          { id: 'b', rsvp: 'declined' },
          { id: 'c', rsvp: 'pending' },
          { id: 'd', rsvp: 'declined' },
        ],
        assignments: [
          { guestId: 'a', seat: null, displacedFrom: {} },
          { guestId: 'b', seat: {}, displacedFrom: null },
        ],
      }),
    ).toEqual({ seats: 4, free: 3, unseated: 2, declinedSeated: 1, displaced: 1 });
  });
});
