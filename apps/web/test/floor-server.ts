/**
 * The floor and seating API in memory, with the behaviour the editor relies on: If-Match
 * revisions, the settings revision, expected seats, displaced guests and restore. Any number of
 * editors, each with its own connection that can be cut, slowed or lose a reply.
 */
import type { ElementDto, FloorPayloadDto, PlanDto } from '@wp/core/contracts/floor';
import type { RuleDto, SeatAssignmentDto } from '@wp/core/contracts/seating';
import { maxSeats, resizedSeatCount } from '@wp/core/floor';
import { sameSeat, type SeatRef } from '@wp/core/seating';
import { ApiError } from '../src/lib/api/error.js';
import type { FloorAdapter, RuleBody } from '../src/lib/floor/adapter.js';
import { FloorEngine, type Notice } from '../src/lib/floor/engine.js';

export const element = (id: string, patch: Partial<ElementDto> = {}): ElementDto => ({
  id,
  type: 'round',
  x: 200,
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
  ...patch,
});

export const GUESTS = ['g1', 'g2', 'g3'];

/** One accepted change of the server, so that a test can ask who did what to whom. */
export interface Accepted {
  by: string;
  /** Changes of one request share it. */
  request: number;
  key: string;
  before: unknown;
  after: unknown;
}

/** The values of a plan under the names a test speaks of. */
export function values(
  elements: Iterable<ElementDto>,
  seats: Iterable<SeatAssignmentDto>,
  plan: PlanDto,
): Map<string, unknown> {
  const found = new Map<string, unknown>();
  for (const e of elements) {
    if (e.deleted) continue;
    found.set(`${e.id}.exists`, true);
    found.set(`${e.id}.position`, `${e.x},${e.y}`);
    for (const key of ['rotation', 'w', 'h', 'seatCount', 'tableLabel', 'locked'] as const) {
      found.set(`${e.id}.${key}`, e[key]);
    }
    found.set(`${e.id}.type`, e.type);
    found.set(`${e.id}.ends`, e.shapeParams.ends ?? false);
  }
  for (const a of seats) {
    if (a.seat) found.set(`${a.guestId}.seat`, `${a.seat.elementId}:${a.seat.seatIndex}`);
  }
  found.set('hall.widthCm', plan.widthCm);
  found.set('hall.heightCm', plan.heightCm);
  found.set('hall.gridCm', plan.gridCm);
  found.set('hall.parts', JSON.stringify(plan.parts));
  return found;
}

export function server(initial: ElementDto[] = [element('t7'), element('t8', { x: 600 })]) {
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
  const elements = new Map(initial.map((e) => [e.id, e]));
  const assignments = new Map<string, SeatAssignmentDto & { revision: number }>();
  const rules = new Map<string, RuleDto>();
  /** Guests who have answered that they will not come. */
  const declined = new Set<string>();
  const log: Accepted[] = [];

  const snapshot = () => values(elements.values(), assignments.values(), plan);
  const bare = ({ revision: _, ...a }: SeatAssignmentDto & { revision: number }) => a;
  const assignment = (guestId: string): SeatAssignmentDto => {
    const held = assignments.get(guestId);
    return held ? bare(held) : { guestId, seat: null, displacedFrom: null };
  };
  const put = (a: SeatAssignmentDto) => assignments.set(a.guestId, { ...a, revision });

  /** Runs one request and writes down what it changed. */
  let requests = 0;
  const accept = <T>(by: string, run: () => T): T => {
    requests += 1;
    const before = snapshot();
    const result = run();
    const after = snapshot();
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(key) === after.get(key)) continue;
      log.push({ by, request: requests, key, before: before.get(key), after: after.get(key) });
    }
    return result;
  };
  const fresh = (id: string, ifMatch: number) => {
    const found = elements.get(id);
    if (!found) throw new ApiError('not_found', 404);
    if (found.revision !== ifMatch || found.deleted) {
      throw new ApiError('stale_version', 409, { element: { ...found } });
    }
    return found;
  };
  const displace = (table: ElementDto, from: number) =>
    [...assignments.values()]
      .filter((a) => a.seat?.elementId === table.id && a.seat.seatIndex >= from)
      .map((a) => {
        const next = {
          guestId: a.guestId,
          seat: null,
          displacedFrom: { ...a.seat!, label: table.tableLabel },
        };
        put(next);
        return next;
      });
  const reseat = (table: ElementDto) =>
    [...assignments.values()].flatMap((a) => {
      const from = a.displacedFrom;
      if (!from || from.elementId !== table.id || from.seatIndex >= table.seatCount) return [];
      const seat: SeatRef = { elementId: table.id, seatIndex: from.seatIndex };
      if ([...assignments.values()].some((other) => sameSeat(other.seat, seat))) return [];
      const next = { guestId: a.guestId, seat, displacedFrom: null };
      put(next);
      return [next];
    });
  const save = (next: ElementDto, seats: SeatAssignmentDto[] = []) => {
    const previousRevision = revision - 1;
    const saved = { ...next, revision };
    elements.set(saved.id, saved);
    return { revision, previousRevision, element: { ...saved }, assignments: seats };
  };

  const payload = (): FloorPayloadDto => ({
    plan: { ...plan, revision },
    elements: [...elements.values()].filter((e) => !e.deleted).map((e) => ({ ...e })),
    guests: GUESTS.map((id) => ({
      id,
      householdId: `h-${id}`,
      firstName: id,
      lastName: id,
      ageGroup: 'adult',
      isPlusOne: false,
      rsvp: 'yes',
    })) as unknown as FloorPayloadDto['guests'],
    households: GUESTS.map((id) => ({ id: `h-${id}`, name: id })),
    assignments: [...assignments.values()].map(bare),
    rules: [...rules.values()],
    limits: {
      maxTables: null,
      tables: initial.length,
      readOnlyElementIds: [],
      seatingRules: true,
      autoseat: true,
    },
    canWrite: true,
  });

  let clock = 1_000_000;
  const editor = (by: string) => {
    let online = true;
    let loseReply = false;
    let held: Promise<void> | null = null;
    let release = () => {};
    const reconnect: (() => void)[] = [];
    /** While set, every request meets this and nothing reaches the server. */
    let down: (() => unknown) | null = null;
    /** One request each; `applied` ones are done by the server before the reply is lost. */
    const faults: { error: () => unknown; applied: boolean }[] = [];
    const waits: number[] = [];
    let writes = 0;
    const open = () => {
      if (!online) throw new ApiError('network', 0);
      if (down) throw down();
    };
    const reach = async () => {
      if (held) await held;
      open();
    };
    /** A write: the server may do it and the answer still be lost on the way back. */
    const write = async <T>(run: () => T): Promise<T> => {
      writes += 1;
      await reach();
      const fault = faults.shift();
      if (fault && !fault.applied) throw fault.error();
      const result = accept(by, run);
      if (fault) throw fault.error();
      if (loseReply) {
        loseReply = false;
        throw new ApiError('network', 0);
      }
      return result;
    };
    const resume = () => {
      for (const resolve of reconnect.splice(0)) resolve();
    };

    const adapter: FloorAdapter = {
      load: async () => {
        open();
        return payload();
      },
      ensure: async () => payload(),
      changes: async (since) => {
        await reach();
        const fault = faults[0];
        if (fault && !fault.applied) throw faults.shift()!.error();
        return {
          revision,
          plan: { ...plan, revision },
          elements: [...elements.values()].filter((e) => e.revision > since).map((e) => ({ ...e })),
          assignments: [...assignments.values()].filter((a) => a.revision > since).map(bare),
          rules: [],
          declinedSeated: [],
        };
      },
      createElement: (body) =>
        write(() => {
          const known = elements.get(body.id);
          // A repeated create answers with what became of the element, as the API does.
          if (known) {
            const previousRevision = revision;
            return { revision, previousRevision, element: { ...known }, assignments: [] };
          }
          revision += 1;
          return save({ ...element(body.id), ...(body as Partial<ElementDto>), deleted: false });
        }),
      updateElement: (id, ifMatch, patch) =>
        write(() => {
          const current = fresh(id, ifMatch);
          const typed = patch.type !== undefined && patch.type !== current.type;
          const next = {
            ...current,
            ...(patch as Partial<ElementDto>),
            shapeParams: typed
              ? ((patch.shapeParams ?? {}) as ElementDto['shapeParams'])
              : { ...current.shapeParams, ...(patch.shapeParams as object) },
          };
          next.seatCount =
            patch.seatCount ?? Math.min(resizedSeatCount(current, next), maxSeats(next));
          revision += 1;
          return save(next, displace(next, next.seatCount));
        }),
      removeElement: (id, ifMatch) =>
        write(() => {
          const current = fresh(id, ifMatch);
          revision += 1;
          return save({ ...current, deleted: true }, displace(current, 0));
        }),
      restoreElement: (id, ifMatch) =>
        write(() => {
          const current = elements.get(id)!;
          if (current.revision !== ifMatch || !current.deleted) {
            throw new ApiError('stale_version', 409, { element: { ...current } });
          }
          revision += 1;
          const back = { ...current, deleted: false };
          return save(back, reseat(back));
        }),
      moveElements: (moves) =>
        write(() => {
          const stale = moves.filter((m) => {
            const current = elements.get(m.id)!;
            return current.revision !== m.revision || current.deleted;
          });
          if (stale.length) {
            throw new ApiError('stale_version', 409, {
              elements: stale.map((m) => ({ ...elements.get(m.id)! })),
            });
          }
          const previousRevision = revision;
          revision += 1;
          const moved = moves.map(({ id, revision: _, ...position }) => {
            const next = { ...elements.get(id)!, ...position, revision };
            elements.set(id, next);
            return { ...next };
          });
          return { revision, previousRevision, elements: moved };
        }),
      updatePlan: (ifMatch, patch) =>
        write(() => {
          if (ifMatch !== plan.settingsRevision) {
            throw new ApiError('stale_version', 409, { plan: { ...plan } });
          }
          const previousRevision = revision;
          revision += 1;
          // Stored and read back as JSON, as the database does: never the object that was sent.
          const stored = JSON.parse(JSON.stringify(patch)) as Partial<PlanDto>;
          plan = { ...plan, ...stored, settingsRevision: revision, revision };
          return { previousRevision, plan: { ...plan }, outOfHall: [] };
        }),
      seating: {
        batch: (ops, expectedRevision) =>
          write(() => {
            if (expectedRevision !== undefined && expectedRevision !== revision) {
              throw new ApiError('stale_version', 409, {});
            }
            if (ops.some((op) => !sameSeat(op.expect, assignment(op.guestId).seat))) {
              throw new ApiError('stale_version', 409, {
                assignments: ops.map((op) => assignment(op.guestId)),
              });
            }
            const moving = new Set(ops.map((op) => op.guestId));
            for (const { to } of ops) {
              if (!to) continue;
              const table = elements.get(to.elementId)!;
              if (table.deleted || to.seatIndex >= table.seatCount) {
                throw new ApiError('stale_version', 409, { elements: [{ ...table }] });
              }
              const taken = [...assignments.values()].filter(
                (a) => !moving.has(a.guestId) && sameSeat(a.seat, to),
              );
              if (taken.length) {
                throw new ApiError('seat_taken', 409, { assignments: taken.map(bare) });
              }
            }
            const previousRevision = revision;
            revision += 1;
            for (const op of ops) put({ guestId: op.guestId, seat: op.to, displacedFrom: null });
            return {
              revision,
              previousRevision,
              assignments: ops.map((op) => assignment(op.guestId)),
            };
          }),
        autoseat: async () => ({
          revision,
          ops: GUESTS.filter((id) => !assignment(id).seat).map((guestId, i) => ({
            guestId,
            expect: null,
            to: { elementId: 't8', seatIndex: 5 + i },
          })),
          unseated: [],
          unmet: [],
        }),
        releaseDeclined: () =>
          write(() => {
            const previousRevision = revision;
            revision += 1;
            const released = [...declined].filter((id) => assignment(id).seat);
            for (const guestId of released) put({ guestId, seat: null, displacedFrom: null });
            return { revision, previousRevision, assignments: released.map(assignment) };
          }),
        createRule: (body: RuleBody) =>
          write(() => {
            const rule = {
              id: `r${rules.size + 1}`,
              ...body,
              revision: ++revision,
              deleted: false,
            };
            rules.set(rule.id, rule);
            return { revision, previousRevision: revision - 1, rule };
          }),
        updateRule: (id, ifMatch, body) =>
          write(() => {
            const current = rules.get(id);
            if (!current || current.revision !== ifMatch) {
              throw new ApiError('stale_version', 409);
            }
            const rule = { ...current, ...body, revision: ++revision };
            rules.set(id, rule);
            return { revision, previousRevision: revision - 1, rule };
          }),
        removeRule: (id) => write(() => void rules.delete(id)),
      },
    };

    const engine = new FloorEngine(adapter, payload(), {
      isOnline: () => online,
      now: () => clock,
      wait: (_, atLeast = 0) => {
        waits.push(atLeast);
        if (online && !down) return tick();
        return new Promise((resolve) => reconnect.push(resolve));
      },
    });
    const notices: Notice[] = [];
    // "remote" only repaints; the others are what the person is told.
    engine.subscribeNotices((n) => n.kind !== 'remote' && notices.push(n));
    return {
      name: by,
      engine,
      notices,
      kinds: () => notices.map((n) => n.kind),
      shown: () =>
        values(
          Object.values(engine.state.elements),
          Object.values(engine.state.assignments),
          engine.state.plan,
        ),
      offline: () => (online = false),
      online: () => {
        online = true;
        if (!down) resume();
      },
      down: (error: () => unknown) => (down = error),
      up: () => {
        down = null;
        if (online) resume();
      },
      fail: (error: () => unknown, { applied = false, times = 1 } = {}) => {
        for (let i = 0; i < times; i += 1) faults.push({ error, applied });
      },
      pass: () => void faults.splice(0),
      later: (ms: number) => (clock += ms),
      writes: () => writes,
      waits,
      loseNextReply: () => (loseReply = true),
      hold: () => {
        held ??= new Promise((resolve) => (release = resolve));
      },
      release: () => {
        held = null;
        release();
      },
    };
  };
  return {
    editor,
    log,
    values: snapshot,
    element: (id: string) => elements.get(id)!,
    plan: () => plan,
    seat: (guestId: string) => assignment(guestId).seat,
    rule: (id: string) => rules.get(id),
    decline: (guestId: string) => void declined.add(guestId),
  };
}

export type Server = ReturnType<typeof server>;
export type Editor = ReturnType<Server['editor']>;

/** What a request can meet on the way, as the browser's API client would throw it. */
export const FAULTS = {
  s500: () => new ApiError('internal_error', 500),
  s502: () => new ApiError('internal_error', 502),
  s503: () => new ApiError('unavailable', 503),
  s504: () => new ApiError('internal_error', 504),
  timeout: () => new DOMException('timed out', 'TimeoutError'),
  busy: () => new ApiError('rate_limited', 429, { retryAfter: 30 }),
  signedOut: () => new ApiError('unauthenticated', 401),
} as const;

/** Lets queued requests run up to the next thing they wait for. */
export const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
