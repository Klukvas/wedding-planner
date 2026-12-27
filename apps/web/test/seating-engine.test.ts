import type {
  ElementDto,
  FloorChangesDto,
  FloorPayloadDto,
  SeatingGuestDto,
} from '@wp/core/contracts/floor';
import type { RuleDto, SeatAssignmentDto } from '@wp/core/contracts/seating';
import type { SeatOp } from '@wp/core/seating';
import { sameSeat } from '@wp/core/seating';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/api/error.js';
import type { FloorAdapter } from '../src/lib/floor/adapter.js';
import { FloorEngine, type Notice } from '../src/lib/floor/engine.js';

const table = (id: string, x: number, revision = 1): ElementDto => ({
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
  revision,
  deleted: false,
});

const guest = (id: string): SeatingGuestDto => ({
  id,
  householdId: 'h1',
  firstName: id,
  lastName: '',
  ageGroup: 'adult',
  side: null,
  groupName: null,
  isPlusOne: false,
  rsvp: 'attending',
});

/** The parts of the API the editor relies on: revisions, If-Match and atomic seat batches. */
function fakeServer() {
  let revision = 1;
  const elements = new Map<string, ElementDto>([
    ['t7', table('t7', 200)],
    ['t8', table('t8', 600)],
  ]);
  const seats = new Map<string, SeatAssignmentDto>();
  const touched = new Map<string, number>();
  const calls: string[] = [];
  let offline = false;

  const stale = (id: string, ifMatch: number) => {
    const element = elements.get(id)!;
    if (element.revision !== ifMatch) {
      throw new ApiError('stale_version', 409, { element: { ...element } });
    }
    return element;
  };
  const save = (element: ElementDto) => {
    const next = { ...element, revision: ++revision };
    elements.set(next.id, next);
    const previousRevision = revision - 1;
    return { revision, previousRevision, element: { ...next }, assignments: [] };
  };
  const net = () => {
    if (offline) throw new ApiError('network', 0);
  };

  const payload = (): FloorPayloadDto => ({
    plan: {
      id: 'p',
      eventId: 'e',
      widthCm: 2000,
      heightCm: 1500,
      gridCm: 20,
      parts: [],
      revision,
      settingsRevision: 1,
    },
    elements: [...elements.values()].filter((e) => !e.deleted),
    guests: ['anna', 'bo', 'cyril'].map(guest),
    households: [{ id: 'h1', name: 'Family' }],
    assignments: [...seats.values()].filter((a) => a.seat || a.displacedFrom),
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

  const adapter: FloorAdapter = {
    load: async () => payload(),
    ensure: async () => payload(),
    changes: async (since): Promise<FloorChangesDto> => {
      net();
      return {
        revision,
        plan: payload().plan,
        elements: [...elements.values()].filter((e) => e.revision > since),
        assignments: [...seats.values()].filter((a) => (touched.get(a.guestId) ?? 0) > since),
        rules: [],
        declinedSeated: [],
      };
    },
    createElement: async (body) => {
      net();
      calls.push('create');
      return save({ ...table(body.id, body.x), ...(body as Partial<ElementDto>) });
    },
    updateElement: async (id, ifMatch, patch) => {
      net();
      calls.push(`update ${id} ${ifMatch}`);
      return save({ ...stale(id, ifMatch), ...(patch as Partial<ElementDto>) });
    },
    removeElement: async (id, ifMatch) => {
      net();
      calls.push(`remove ${id}`);
      return save({ ...stale(id, ifMatch), deleted: true });
    },
    restoreElement: async (id, ifMatch) => {
      net();
      calls.push(`restore ${id}`);
      return save({ ...stale(id, ifMatch), deleted: false });
    },
    moveElements: async (moves) => {
      net();
      calls.push(`move ${moves.map((m) => m.id).join()}`);
      for (const m of moves) stale(m.id, m.revision);
      const next = ++revision;
      return {
        revision: next,
        previousRevision: next - 1,
        elements: moves.map(({ id, revision: _, ...position }) => {
          const element = { ...elements.get(id)!, ...position, revision: next };
          elements.set(id, element);
          return { ...element };
        }),
      };
    },
    updatePlan: async () => ({ previousRevision: revision, plan: payload().plan, outOfHall: [] }),
    seating: {
      batch: async (ops: SeatOp[]) => {
        net();
        calls.push('batch');
        if (ops.some((op) => !sameSeat(op.expect, seats.get(op.guestId)?.seat ?? null))) {
          throw new ApiError('stale_version', 409, {
            assignments: ops.map(
              (op) =>
                seats.get(op.guestId) ?? { guestId: op.guestId, seat: null, displacedFrom: null },
            ),
          });
        }
        revision += 1;
        const assignments = ops.map((op) => {
          const a = { guestId: op.guestId, seat: op.to, displacedFrom: null };
          seats.set(op.guestId, a);
          touched.set(op.guestId, revision);
          return a;
        });
        return { revision, previousRevision: revision - 1, assignments };
      },
      autoseat: async () => ({ revision, ops: [], unseated: [], unmet: [] }),
      releaseDeclined: async () => ({ revision, previousRevision: revision, assignments: [] }),
      createRule: async () => {
        throw new Error('unused');
      },
      updateRule: async () => {
        throw new Error('unused');
      },
      removeRule: async () => ({}),
    },
  };

  return {
    adapter,
    calls,
    elements,
    seats,
    setOffline: (value: boolean) => (offline = value),
    editor(options: ConstructorParameters<typeof FloorEngine>[2] = {}) {
      const engine = new FloorEngine(adapter, payload(), options);
      const notices: Notice[] = [];
      engine.subscribeNotices((n) => notices.push(n));
      return { engine, notices };
    },
  };
}

const x = (engine: FloorEngine, id: string) => engine.state.elements[id]?.x;
const move = (engine: FloorEngine, id: string, to: number, merge?: string) =>
  engine.change(
    (doc) => {
      doc.elements[id]!.x = to;
    },
    { merge },
  );
const sit = (engine: FloorEngine, guestId: string, elementId: string, seatIndex: number) =>
  engine.change((doc) => {
    doc.seats[guestId] = { elementId, seatIndex };
  });

describe('optimistic changes', () => {
  it('shows a move at once and sends changes of one element in order', async () => {
    const server = fakeServer();
    const { engine } = server.editor();
    move(engine, 't7', 240);
    expect(x(engine, 't7')).toBe(240);
    expect(engine.state.pending).toBe(1);
    move(engine, 't7', 280);
    await engine.settled();
    // The second request carries the revision the first one received.
    expect(server.calls).toEqual(['update t7 1', 'update t7 2']);
    expect(server.elements.get('t7')!.x).toBe(280);
    expect(engine.state.pending).toBe(0);
  });

  it('folds repeated nudges into one request and one undo step', async () => {
    const server = fakeServer();
    const { engine } = server.editor({ now: () => 1000 });
    for (const to of [210, 220, 230]) move(engine, 't7', to, 'nudge');
    await engine.settled();
    expect(server.calls).toHaveLength(1);
    expect(server.elements.get('t7')!.x).toBe(230);
    engine.undo();
    await engine.settled();
    expect(server.elements.get('t7')!.x).toBe(200);
  });

  it('moves a selection as one bulk request', async () => {
    const server = fakeServer();
    const { engine } = server.editor();
    engine.change((doc) => {
      doc.elements.t7!.x += 20;
      doc.elements.t8!.x += 20;
    });
    await engine.settled();
    expect(server.calls).toEqual(['move t7,t8']);
  });

  it('keeps editing a new table before the server has confirmed it', async () => {
    const server = fakeServer();
    const { engine } = server.editor();
    engine.change((doc) => {
      doc.elements.mine = table('mine', 900, 0);
    });
    move(engine, 'mine', 940);
    await engine.settled();
    expect(x(engine, 'mine')).toBe(940);
    engine.undo();
    engine.undo();
    await engine.settled();
    expect(engine.state.elements.mine).toBeUndefined();
    expect(server.elements.get('mine')!.deleted).toBe(true);
    engine.redo();
    await engine.settled();
    expect(server.calls.at(-1)).toBe('restore mine');
  });

  it('waits out a lost connection and then delivers', async () => {
    const server = fakeServer();
    let online = false;
    server.setOffline(true);
    const { engine } = server.editor({
      isOnline: () => online,
      wait: async () => {
        online = true;
        server.setOffline(false);
      },
    });
    move(engine, 't7', 260);
    await engine.settled();
    expect(server.elements.get('t7')!.x).toBe(260);
    expect(engine.state.link).toBe('ok');
  });
});

describe('undo and redo', () => {
  it('brings back a deleted table through restore and undoes seating', async () => {
    const server = fakeServer();
    const { engine } = server.editor();
    sit(engine, 'anna', 't7', 0);
    engine.change((doc) => {
      delete doc.elements.t7;
    });
    expect(engine.state.assignments.anna?.displacedFrom?.elementId).toBe('t7');
    await engine.settled();
    engine.undo();
    await engine.settled();
    expect(server.calls.at(-1)).toBe('restore t7');
    expect(engine.state.elements.t7).toBeDefined();
  });

  it('swaps two guests and swaps them back in one step', async () => {
    const server = fakeServer();
    const { engine } = server.editor();
    sit(engine, 'anna', 't7', 0);
    sit(engine, 'bo', 't7', 1);
    engine.change((doc) => {
      doc.seats.anna = { elementId: 't7', seatIndex: 1 };
      doc.seats.bo = { elementId: 't7', seatIndex: 0 };
    });
    await engine.settled();
    engine.undo();
    await engine.settled();
    expect(server.seats.get('anna')!.seat!.seatIndex).toBe(0);
    expect(server.seats.get('bo')!.seat!.seatIndex).toBe(1);
    engine.redo();
    await engine.settled();
    expect(server.seats.get('anna')!.seat!.seatIndex).toBe(1);
  });

  it('keeps fifty steps', async () => {
    const server = fakeServer();
    const { engine } = server.editor();
    for (let i = 1; i <= 60; i += 1) move(engine, 't7', 200 + i * 10);
    await engine.settled();
    let steps = 0;
    while (engine.state.canUndo) {
      engine.undo();
      steps += 1;
    }
    await engine.settled();
    expect(steps).toBe(50);
    expect(server.elements.get('t7')!.x).toBe(300);
  });
});

describe('two editors', () => {
  it('merges changes of different tables without a conflict', async () => {
    const server = fakeServer();
    const first = server.editor();
    const second = server.editor();
    move(first.engine, 't7', 300);
    move(second.engine, 't8', 700);
    await Promise.all([first.engine.settled(), second.engine.settled()]);
    await Promise.all([first.engine.poll(), second.engine.poll()]);
    for (const { engine, notices } of [first, second]) {
      expect([x(engine, 't7'), x(engine, 't8')]).toEqual([300, 700]);
      expect(notices.filter((n) => n.kind === 'conflict')).toEqual([]);
    }
  });

  it('reloads only the element changed by the other editor and forgets its history', async () => {
    const server = fakeServer();
    const first = server.editor();
    const second = server.editor();
    move(second.engine, 't8', 640);
    await second.engine.settled();
    move(first.engine, 't7', 300);
    await first.engine.settled();
    // The second editor still believes t7 is at revision 1.
    move(second.engine, 't7', 100);
    await second.engine.settled();
    expect(x(second.engine, 't7')).toBe(300);
    expect(x(second.engine, 't8')).toBe(640);
    expect(second.notices.find((n) => n.kind === 'conflict')).toMatchObject({
      element: { id: 't7' },
    });
    second.engine.undo();
    await second.engine.settled();
    // Only the step on t8 was left to undo.
    expect(server.elements.get('t8')!.x).toBe(600);
    expect(server.elements.get('t7')!.x).toBe(300);
    expect(second.engine.state.canUndo).toBe(false);
  });

  it('does not undo a seat the other editor has changed since', async () => {
    const server = fakeServer();
    const first = server.editor();
    const second = server.editor();
    sit(first.engine, 'anna', 't7', 0);
    await first.engine.settled();
    await second.engine.poll();
    sit(second.engine, 'anna', 't8', 2);
    await second.engine.settled();
    await first.engine.poll();
    expect(first.engine.state.assignments.anna?.seat).toEqual({ elementId: 't8', seatIndex: 2 });
    first.engine.undo();
    await first.engine.settled();
    expect(first.engine.state.assignments.anna?.seat).toEqual({ elementId: 't8', seatIndex: 2 });
    expect(first.notices.map((n) => n.kind)).toContain('replay_conflict');
    expect(first.engine.state.canUndo).toBe(false);
  });

  it('answers a stale seat change with the current seats', async () => {
    const server = fakeServer();
    const first = server.editor();
    const second = server.editor();
    sit(first.engine, 'anna', 't7', 0);
    await first.engine.settled();
    sit(second.engine, 'anna', 't8', 2);
    await second.engine.settled();
    expect(second.engine.state.assignments.anna?.seat).toEqual({ elementId: 't7', seatIndex: 0 });
    expect(second.notices.map((n) => n.kind)).toContain('seats_conflict');
  });
});

describe('new elements', () => {
  it('confirms a new table under the id the editor chose', async () => {
    const server = fakeServer();
    const { engine, notices } = server.editor();
    engine.change((doc) => {
      doc.elements.mine = table('mine', 900, 0);
    });
    await engine.settled();
    expect(engine.state.elements.mine?.revision).toBeGreaterThan(0);
    expect(server.elements.has('mine')).toBe(true);
    expect(notices).toEqual([]);
  });

  it('shows the table a partner added while our own is still on its way', async () => {
    const server = fakeServer();
    const first = server.editor();
    const second = server.editor();
    second.engine.change((doc) => {
      doc.elements.theirs = table('theirs', 1400, 0);
    });
    await second.engine.settled();
    first.engine.change((doc) => {
      doc.elements.mine = table('mine', 900, 0);
    });
    await first.engine.poll();
    await first.engine.settled();
    await first.engine.poll();
    expect(Object.keys(first.engine.state.elements)).toEqual(
      expect.arrayContaining(['theirs', 'mine']),
    );
  });
});

describe('rules', () => {
  it('sends the revision it saw and reloads when the partner was faster', async () => {
    const server = fakeServer();
    const seen: (number | undefined)[] = [];
    let stale = false;
    const answer = (rule: Omit<RuleDto, 'deleted' | 'revision'>) => {
      if (stale) throw new ApiError('stale_version', 409);
      return {
        revision: 2,
        previousRevision: 1,
        rule: { ...rule, deleted: false, revision: seen.length },
      };
    };
    server.adapter.seating!.createRule = async (body) => {
      seen.push(undefined);
      return answer({ id: 'r1', ...body });
    };
    server.adapter.seating!.updateRule = async (id, revision, body) => {
      seen.push(revision);
      return answer({ id, ...body });
    };
    const { engine, notices } = server.editor();
    const body = { type: 'apart' as const, members: [{ guestId: 'anna' }, { guestId: 'bo' }] };
    await engine.saveRule(body);
    await engine.saveRule(body, 'r1');
    stale = true;
    expect(await engine.saveRule(body, 'r1')).toBe(false);
    expect(seen).toEqual([undefined, 1, 2]);
    expect(notices.map((n) => n.kind)).toContain('rules_conflict');
  });
});
