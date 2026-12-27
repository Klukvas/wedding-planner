/**
 * The plan as the editor sees it. Every own edit is a set of writes, each with the value it was
 * based on. What the server has confirmed is kept apart (`base`); the screen shows it with the
 * unsent writes on top. A write is applied, merged with what a co-editor did to other values, or
 * refused with a notice. Co-editors are followed by polling.
 */
import type {
  ElementDto,
  FloorPayloadDto,
  PlanDto,
  SeatingGuestDto,
  SeatingLimitsDto,
} from '@wp/core/contracts/floor';
import type { RuleDto, SeatAssignmentDto } from '@wp/core/contracts/seating';
import { isTableType, maxSeats } from '@wp/core/floor';
import { sameSeat, type SeatOp, type SeatRef } from '@wp/core/seating';
import { freeze, produce, type Draft } from 'immer';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { ApiError } from '../api/error';
import type { CreateElementBody, ElementPatch, FloorAdapter, PlanPatch, RuleBody } from './adapter';
import {
  composite,
  diffDoc,
  HALL_FIELDS,
  isGeometry,
  pickHall,
  propsBetween,
  sameAs,
  sameValue,
  valueOf,
  withValue,
  type Change,
  type Doc,
  type HallField,
  type Prop,
  type UnsentAction,
  type Write,
} from './doc';
import { classify, type Failure, type Link } from './failure';
import { bare, History, type Replay } from './history';

export interface EngineState {
  plan: PlanDto;
  elements: Record<string, ElementDto>;
  guests: Record<string, SeatingGuestDto>;
  households: Record<string, string>;
  /** Guests with a seat or on the "lost their seat" list. */
  assignments: Record<string, SeatAssignmentDto>;
  rules: Record<string, RuleDto>;
  limits: SeatingLimitsDto;
  /** Tables of the wedding's other plans; they count towards the same limit. */
  otherTables: number;
  canWrite: boolean;
  /** Changes not yet confirmed. */
  pending: number;
  /** Why the plan is not reaching the server; `ok` when it is. */
  link: Link;
  failed: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export type Notice =
  /** An edit of this element was not applied: somebody else was there first. */
  | { kind: 'conflict'; element: ElementDto; intent?: number }
  /** An undo or redo was not applied; `partial` when the rest of the step was. */
  | { kind: 'replay_conflict'; partial?: boolean }
  | { kind: 'remote'; ids: string[] }
  | { kind: 'seats_conflict'; guestIds: string[] }
  | { kind: 'plan_conflict' }
  | { kind: 'rules_conflict' }
  | { kind: 'error'; error: unknown };

export interface EngineOptions {
  isOnline?: () => boolean;
  /** Resolves when it is worth trying again, never before `atLeast` milliseconds. */
  wait?: (attempt: number, atLeast?: number) => Promise<void>;
  now?: () => number;
}

export interface ChangeOptions {
  /** Successive changes with the same key become one step and one request. */
  merge?: string;
  /**
   * Turns the plan of now into what the person saw when they started: a typed field or a drag
   * takes time, and somebody else may have changed the value meanwhile.
   */
  seen?: (doc: Draft<Doc>) => void;
}

interface Submit extends Omit<ChangeOptions, 'seen'> {
  expectedRevision?: number;
  replay?: { direction: 'undo' | 'redo'; of: Write[][] };
}

interface Job {
  type: 'element' | 'moves' | 'seats' | 'plan' | 'dismiss';
  /** Jobs sharing a key are sent one after another. */
  keys: string[];
  /** Set while the job waits, so that a later change of the same thing can join it. */
  merge?: string;
  writes: Write[];
  expectedRevision?: number;
  /** A request is out: what the server reports may already be ours. */
  inflight: boolean;
  /** A request may have reached the server, though no reply said so. */
  sent: boolean;
  /** Why it is waiting to be sent again. */
  trouble?: Link;
}

const unseated = (guestId: string): SeatAssignmentDto => ({
  guestId,
  seat: null,
  displacedFrom: null,
});

const indexById = <T extends { id: string }>(list: readonly T[]): Record<string, T> =>
  Object.fromEntries(list.map((item) => [item.id, item]));

const sameAssignment = (a: SeatAssignmentDto, b: SeatAssignmentDto) =>
  sameSeat(a.seat, b.seat) &&
  a.displacedFrom?.elementId === b.displacedFrom?.elementId &&
  a.displacedFrom?.seatIndex === b.displacedFrom?.seatIndex;

export const countTables = (elements: Record<string, ElementDto>): number =>
  Object.values(elements).filter((e) => isTableType(e.type)).length;

export function seatsOfAssignments(
  assignments: Record<string, SeatAssignmentDto>,
): Record<string, SeatRef> {
  const seats: Record<string, SeatRef> = {};
  for (const a of Object.values(assignments)) if (a.seat) seats[a.guestId] = a.seat;
  return seats;
}

/** Ids are chosen here so that a repeated create finds the element instead of adding another. */
export function newElementId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // randomUUID needs a secure context; a phone on the local network is not one.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

export class FloorEngine {
  store: StoreApi<EngineState>;
  private readonly history = new History();
  /** What the server has confirmed, deleted elements included. */
  private readonly elements = new Map<string, ElementDto>();
  private readonly assignments = new Map<string, SeatAssignmentDto>();
  private plan: PlanDto;
  /** Where the next poll starts. */
  private cursor: number;
  /** The newest revision any reply of ours has carried. */
  private latest: number;
  private readonly jobs = new Set<Job>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly waiting = new Map<string, Job>();
  private readonly listeners = new Set<(notice: Notice) => void>();
  private readonly queueListeners = new Set<() => void>();
  private polling: Promise<void> | null = null;
  private disposed = false;
  /** Why the last read failed. */
  private unread: Link = 'ok';
  /** No request before this moment: the server asked for a pause. */
  private quietUntil = 0;
  private intents = 0;
  /** Requests outside the queue. */
  private direct = 0;
  private guarding = false;
  private readonly isOnline: () => boolean;
  private readonly wait: (attempt: number, atLeast?: number) => Promise<void>;
  private readonly now: () => number;

  constructor(
    readonly adapter: FloorAdapter,
    payload: FloorPayloadDto,
    options: EngineOptions = {},
  ) {
    this.isOnline =
      options.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine);
    this.wait =
      options.wait ??
      ((attempt, atLeast = 0) =>
        new Promise((resolve) =>
          setTimeout(resolve, Math.max(atLeast, Math.min(8000, 500 * 2 ** attempt))),
        ));
    this.now = options.now ?? Date.now;
    this.plan = payload.plan;
    this.cursor = payload.plan.revision;
    this.latest = payload.plan.revision;
    this.store = createStore<EngineState>(() => ({
      plan: payload.plan,
      elements: {},
      guests: {},
      households: {},
      assignments: {},
      rules: {},
      limits: payload.limits,
      otherTables: 0,
      canWrite: payload.canWrite,
      pending: 0,
      link: 'ok',
      failed: false,
      canUndo: false,
      canRedo: false,
    }));
    this.replace(payload);
    // Server rendering and hydration read a store's initial state, so it must already hold the plan.
    const loaded = this.store.getState();
    this.store = createStore<EngineState>(() => loaded);
  }

  subscribeNotices(listener: (notice: Notice) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called after anything that may have changed what is unsent. */
  subscribeQueue(listener: () => void): () => void {
    this.queueListeners.add(listener);
    return () => this.queueListeners.delete(listener);
  }

  /**
   * After the returned function ran nothing is read from the server any more. What is queued is
   * still sent: leaving the editor never drops a change.
   */
  connect(): () => void {
    this.disposed = false;
    return () => {
      this.disposed = true;
    };
  }

  /** Counts own actions, so that a wait can tell whether the person kept working. */
  get edits(): number {
    return this.intents;
  }

  get state(): EngineState {
    return this.store.getState();
  }

  /** How far the plan of the server has been read. */
  get revision(): number {
    return this.cursor;
  }

  /** Resolves when nothing is on its way. */
  async settled(): Promise<void> {
    for (;;) {
      const tails = [...this.tails.values()];
      await Promise.all(tails);
      if ([...this.tails.values()].every((tail) => tails.includes(tail))) return;
    }
  }

  /** Resolves true when everything is saved, false as soon as saving has to wait. */
  async whenSaved(): Promise<boolean> {
    if (this.jobs.size === 0) return true;
    if (this.state.link !== 'ok') return false;
    let stop = () => {};
    const stuck = new Promise<boolean>((resolve) => {
      stop = this.store.subscribe((s) => s.link !== 'ok' && resolve(false));
    });
    try {
      return await Promise.race([this.settled().then(() => true), stuck]);
    } finally {
      stop();
    }
  }

  /** Own actions not yet confirmed; several folded into one request count as one. */
  unsaved(): number {
    const actions = new Set<number>();
    for (const job of this.jobs) {
      for (const write of job.writes) {
        if (!write.refused) actions.add(job.merge ? job.writes[0]!.intent : write.intent);
      }
    }
    return actions.size;
  }

  /**
   * Own actions not yet confirmed, one per action as it was made. Undo and redo are left out, and
   * so is what an unsent undo takes back: after a fresh load they would not mean the same.
   */
  queued(): UnsentAction[] {
    const live = [...this.jobs]
      .filter((job) => job.type !== 'dismiss')
      .flatMap((job) => job.writes.filter((w) => !w.refused).map((write) => ({ job, write })))
      .sort((a, b) => a.write.intent - b.write.intent);
    const last = new Map<Write, 'undo' | 'redo'>();
    for (const { replay } of live.map(({ write }) => write)) {
      if (replay) for (const of of replay.of) last.set(of, replay.direction);
    }
    const actions = new Map<number, UnsentAction>();
    for (const { job, write } of live) {
      if (write.replay || last.get(write) === 'undo') continue;
      const action = actions.get(write.intent) ?? {
        intent: write.intent,
        ...(job.expectedRevision !== undefined && { expectedRevision: job.expectedRevision }),
        writes: [],
      };
      action.writes.push(bare(write));
      actions.set(write.intent, action);
    }
    return [...actions.values()];
  }

  /** Makes again, one by one, actions an earlier page did not get to send; how many applied. */
  resume(actions: readonly UnsentAction[]): number {
    return actions.filter(
      ({ writes, expectedRevision }) => this.submit([...writes], { expectedRevision }) !== null,
    ).length;
  }

  // --- user actions ------------------------------------------------------------------------

  /** One action and one step of undo. Its number, or null when nothing was applied. */
  change(recipe: (doc: Draft<Doc>) => void, options: ChangeOptions = {}): number | null {
    const current = this.doc();
    const seen = options.seen ? produce(current, options.seen) : current;
    return this.submit(diffDoc(seen, produce(seen, recipe)), { merge: options.merge });
  }

  /**
   * Applies what a drag or a handle did to elements it picked up as `seen`. An element whose
   * dragged properties somebody has changed since then stays as it is now, with a notice.
   */
  commitGesture(
    seen: readonly ElementDto[],
    results: readonly ElementDto[],
    fields: readonly (keyof ElementDto)[],
  ): number | null {
    return this.change(
      (doc) => {
        seen.forEach((from, i) => {
          const target = doc.elements[from.id]! as unknown as Record<string, unknown>;
          for (const field of fields) {
            if (!sameValue(from[field], results[i]![field])) target[field] = results[i]![field];
          }
        });
      },
      {
        seen: (doc) => {
          for (const element of seen) doc.elements[element.id] = element;
        },
      },
    );
  }

  /** An edit that can no longer be made: what it was for has gone or changed underneath. */
  reject(element: ElementDto): void {
    this.emit({ kind: 'conflict', element: this.elements.get(element.id) ?? element });
  }

  /** Applies an autoseat proposal; refused if anything changed since it was computed. */
  applyProposal(ops: readonly SeatOp[], expectedRevision: number): number | null {
    const doc = this.doc();
    const next = produce(doc, (draft) => {
      for (const op of ops) {
        if (op.to) draft.seats[op.guestId] = op.to;
        else delete draft.seats[op.guestId];
      }
    });
    return this.submit(diffDoc(doc, next), { expectedRevision });
  }

  /** Takes back the last step, or the given action. */
  undo(intent?: number): void {
    const step = this.history.undo(intent);
    if (!step && intent !== undefined && !this.history.undone(intent)) {
      this.emit({ kind: 'replay_conflict' });
    }
    this.replay('undo', step);
  }

  redo(): void {
    this.replay('redo', this.history.redo());
  }

  private replay(direction: 'undo' | 'redo', step: Replay | null): void {
    if (!step || !this.state.canWrite) return this.flags();
    // The latest step is answered for, never passed over for an older one.
    if (step.taken > 0) {
      this.emit({ kind: 'replay_conflict', ...(step.changes.length > 0 && { partial: true }) });
    }
    if (step.changes.length === 0) return this.flags();
    this.submit(
      step.changes.map(({ change }) => change),
      { replay: { direction, of: step.changes.map(({ of }) => of) } },
    );
  }

  /** Forgets a "lost their seat" entry. */
  dismissLost(guestId: string): void {
    const write: Write = {
      kind: 'seat',
      id: guestId,
      before: null,
      after: null,
      intent: ++this.intents,
    };
    this.enqueue({ type: 'dismiss', keys: ['seats'], writes: [write] });
    this.render();
  }

  async releaseDeclined(): Promise<void> {
    await this.request('seats_conflict', async () => {
      const result = await this.adapter.seating!.releaseDeclined();
      this.latest = Math.max(this.latest, result.revision);
      const released = new Set(result.assignments.map((a) => a.guestId));
      this.history.forget((w) => w.kind === 'seat' && released.has(w.id));
      for (const a of result.assignments) this.assignments.set(a.guestId, a);
      this.render();
      this.flags();
    });
  }

  /** `revision` is the one the person was editing; a later one of a co-editor refuses the save. */
  async saveRule(body: RuleBody, ruleId?: string, revision?: number): Promise<boolean> {
    if (ruleId && !this.state.rules[ruleId]) {
      this.emit({ kind: 'rules_conflict' });
      return false;
    }
    return this.request('rules_conflict', async () => {
      const seating = this.adapter.seating!;
      const current = ruleId ? this.state.rules[ruleId] : undefined;
      const { rule } = current
        ? await seating.updateRule(current.id, revision ?? current.revision, body)
        : await seating.createRule(body);
      this.store.setState((s) => ({ rules: { ...s.rules, [rule.id]: rule } }));
    });
  }

  async removeRule(ruleId: string): Promise<boolean> {
    return this.request('rules_conflict', async () => {
      const current = this.state.rules[ruleId];
      if (!current) return;
      await this.adapter.seating!.removeRule(ruleId, current.revision);
      this.store.setState((s) => {
        const rules = { ...s.rules };
        delete rules[ruleId];
        return { rules };
      });
    });
  }

  /**
   * The size, shape and grid of the hall; one undoable step like any other. Edits sharing a
   * `merge` key within a short while become one step and one request.
   */
  updatePlan(patch: PlanPatch, seen?: Partial<PlanDto>, options: { merge?: string } = {}): void {
    this.change(
      (doc) => {
        Object.assign(doc.hall, patch);
      },
      {
        merge: options.merge,
        ...(seen && {
          seen: (doc: Draft<Doc>) => {
            Object.assign(doc.hall, pickHall(seen));
          },
        }),
      },
    );
  }

  // --- following the server ----------------------------------------------------------------

  poll(): Promise<void> {
    if (this.now() < this.quietUntil) return Promise.resolve();
    this.polling ??= this.pull()
      .then(() => {})
      .finally(() => {
        this.polling = null;
      });
    return this.polling;
  }

  /** True when the plan was read. */
  async reload(): Promise<boolean> {
    let payload;
    try {
      payload = await this.adapter.load();
    } catch (error) {
      this.missed(classify(error));
      return false;
    }
    if (this.disposed) return false;
    // No plan where there was one: it is gone, or no longer the person's to see.
    if (!payload) {
      this.missed({ kind: 'no_access', readOnly: false });
      return false;
    }
    this.replace(payload);
    return true;
  }

  /** A read that brought nothing. */
  private missed(failure: Failure): void {
    if (failure.kind === 'retry') {
      this.unread = failure.link;
      if (failure.afterMs) this.quietUntil = this.now() + failure.afterMs;
    } else if (failure.kind === 'no_access') {
      this.unread = 'no_access';
      this.store.setState({ canWrite: false });
    } else return;
    this.relink();
  }

  private relink(): void {
    let link = this.unread;
    for (const job of this.jobs) if (job.trouble) link = job.trouble;
    if (link !== this.state.link) this.store.setState({ link });
  }

  /** After a version restore nothing of the old history applies. */
  forgetHistory(): void {
    this.history.clear();
    this.flags();
  }

  /** Reads what others did; what went wrong when that did not work. */
  private async pull(): Promise<{ failure: Failure; error: unknown } | null> {
    let changes;
    try {
      changes = await this.adapter.changes(this.cursor);
    } catch (error) {
      const failure = classify(error);
      this.missed(failure);
      return { failure, error };
    }
    if (this.disposed) return null;
    const regained = this.unread === 'no_access';
    this.unread = 'ok';
    this.relink();
    if (regained) await this.reload();

    this.adoptPlan(changes.plan);

    const remote: string[] = [];
    for (const element of changes.elements) {
      const known = this.elements.get(element.id);
      if (known && known.revision >= element.revision) continue;
      if (!this.pendingOn(element.id).length) remote.push(element.id);
      this.adopt(element);
    }

    let unknown = false;
    for (const assignment of changes.assignments) {
      if (!this.state.guests[assignment.guestId]) unknown = true;
      this.adoptAssignment(assignment);
    }

    if (changes.rules.length > 0) {
      this.store.setState((s) => {
        const rules = { ...s.rules };
        for (const rule of changes.rules) {
          if (rule.deleted) delete rules[rule.id];
          else rules[rule.id] = rule;
        }
        return { rules };
      });
    }

    this.cursor = changes.revision;
    this.render();
    this.flags();
    if (remote.length > 0) this.emit({ kind: 'remote', ids: remote });

    // Answers do not move the revision: compare who declined with what we show.
    const declined = new Set(changes.declinedSeated);
    const { guests, assignments } = this.state;
    const stale = Object.keys(assignments).some(
      (id) => (guests[id]?.rsvp === 'declined') !== declined.has(id),
    );
    if (unknown || stale) await this.reload();
    return null;
  }

  private replace(payload: FloorPayloadDto): void {
    // A read that started before our latest change landed would take it back off the screen.
    if (payload.plan.revision < this.latest) return;
    this.adoptPlan(payload.plan);
    this.cursor = payload.plan.revision;
    const present = new Set(payload.elements.map((e) => e.id));
    // Keep tombstones: undoing a deletion needs their revision.
    for (const [id, element] of this.elements) {
      if (present.has(id) || element.deleted) continue;
      const gone = { ...element, deleted: true };
      this.elements.set(id, gone);
      this.theirs(element, gone);
    }
    for (const element of payload.elements) this.adopt(element);
    const held = new Map(payload.assignments.map((a) => [a.guestId, a]));
    for (const id of new Set([...this.assignments.keys(), ...held.keys()])) {
      this.adoptAssignment(held.get(id) ?? unseated(id));
    }

    this.store.setState({
      guests: indexById(payload.guests),
      households: Object.fromEntries(payload.households.map((h) => [h.id, h.name])),
      rules: indexById(payload.rules),
      limits: payload.limits,
      otherTables: Math.max(
        0,
        payload.limits.tables - payload.elements.filter((e) => isTableType(e.type)).length,
      ),
      canWrite: payload.canWrite,
    });
    this.render();
    this.flags();
  }

  // --- what is shown -----------------------------------------------------------------------

  private doc(): Doc {
    const { plan, elements, assignments } = this.state;
    const hall = {
      widthCm: plan.widthCm,
      heightCm: plan.heightCm,
      gridCm: plan.gridCm,
      parts: plan.parts,
    };
    return freeze({ hall, elements, seats: seatsOfAssignments(assignments) }, true);
  }

  /** The confirmed plan with every unsent write on top, in the order they were made. */
  private render(): void {
    const elements: Record<string, ElementDto> = {};
    for (const element of this.elements.values()) {
      if (!element.deleted) elements[element.id] = element;
    }
    const assignments: Record<string, SeatAssignmentDto> = {};
    for (const a of this.assignments.values()) {
      if (a.seat || a.displacedFrom) assignments[a.guestId] = a;
    }
    let plan = this.plan;
    /** Removed by an unsent write, in case a later one brings them back. */
    const removed = new Map<string, ElementDto>();
    const displace = (element: ElementDto, from: number) => {
      for (const a of Object.values(assignments)) {
        if (a.seat?.elementId !== element.id || a.seat.seatIndex < from) continue;
        assignments[a.guestId] = {
          guestId: a.guestId,
          seat: null,
          displacedFrom: { ...a.seat, label: element.tableLabel },
        };
      }
    };
    for (const job of this.jobs) {
      for (const write of job.writes) {
        if (write.refused) continue;
        if (write.kind === 'hall') plan = { ...plan, [write.id]: write.after };
        else if (write.kind === 'seat') {
          if (write.after) {
            assignments[write.id] = { guestId: write.id, seat: write.after, displacedFrom: null };
          } else delete assignments[write.id];
        } else if (write.kind === 'element') {
          const element = elements[write.id];
          if (!element) continue;
          if (write.prop === 'seatCount' && (write.after as number) < element.seatCount) {
            displace(element, write.after as number);
          }
          elements[write.id] = withValue(element, write.prop, write.after);
        } else if (write.after) {
          const back = removed.get(write.id) ?? this.elements.get(write.id) ?? write.element;
          elements[write.id] ??= back.deleted ? { ...back, deleted: false } : back;
        } else {
          const element = elements[write.id];
          if (!element) continue;
          removed.set(write.id, element);
          delete elements[write.id];
          displace(element, 0);
        }
      }
    }
    const shown = this.state;
    this.store.setState({
      plan: sameValue(shown.plan, plan) ? shown.plan : plan,
      elements: freeze(kept(shown.elements, elements), true),
      assignments: kept(shown.assignments, assignments),
      pending: this.jobs.size + this.direct,
    });
    for (const listener of this.queueListeners) listener();
  }

  // --- submitting --------------------------------------------------------------------------

  /** Checks each change against what is there now, and queues the ones that still hold. */
  private submit(changes: Change[], options: Submit): number | null {
    if (!this.state.canWrite || changes.length === 0) return null;
    const doc = this.doc();
    const intent = ++this.intents;
    // Values of one element are taken or left together, and so are the seats of one action.
    const unit = (change: Change) =>
      change.kind === 'seat' ? 'seats' : `${change.kind}:${change.id}`;
    const verdicts = changes.map((change) => this.verdict(doc, change, changes, options));
    const lost = new Set(changes.flatMap((c, i) => (verdicts[i] === 'lost' ? [unit(c)] : [])));
    const writes: Write[] = [];
    const replayed: Write[] = [];
    changes.forEach((change, i) => {
      const of = options.replay?.of[i];
      const write: Write = {
        ...change,
        intent,
        ...(of ? { replay: { direction: options.replay!.direction, of } } : null),
      };
      if (lost.has(unit(change))) replayed.push(write);
      else if (verdicts[i] === 'apply') writes.push(write);
    });
    if (replayed.length > 0) this.tell(replayed);
    if (writes.length === 0) {
      this.flags();
      return null;
    }
    if (!options.replay) {
      this.history.push({ intent, writes, merge: options.merge, at: this.now() });
    }
    this.store.setState({ failed: false });
    this.queue(writes, options);
    this.render();
    this.flags();
    return intent;
  }

  /** `done`: already so. `lost`: somebody has changed it since it was looked at. */
  private verdict(
    doc: Doc,
    change: Change,
    all: readonly Change[],
    { replay }: Submit,
  ): 'apply' | 'done' | 'lost' {
    if (change.kind === 'hall' || change.kind === 'seat') {
      const current = change.kind === 'hall' ? doc.hall[change.id] : (doc.seats[change.id] ?? null);
      if (sameAs(change, current, change.after)) return 'done';
      return sameAs(change, current, change.before) ? 'apply' : 'lost';
    }
    const element = doc.elements[change.id];
    if (change.kind === 'exists') {
      if (change.after) return element ? 'done' : 'apply';
      if (!element) return 'done';
      // Undoing an addition must not unseat guests a co-editor has put there.
      const others = Object.entries(doc.seats).some(
        ([guestId, seat]) =>
          seat.elementId === change.id && !all.some((c) => c.kind === 'seat' && c.id === guestId),
      );
      return replay?.direction === 'undo' && others ? 'lost' : 'apply';
    }
    if (!element) return 'lost';
    const current = valueOf(element, change.prop);
    if (sameValue(current, change.after)) return 'done';
    if (!sameValue(current, change.before)) return 'lost';
    const unlocking = all.some(
      (c) => c.kind === 'element' && c.id === change.id && c.prop === 'locked',
    );
    return element.locked && isGeometry(change.prop) && !unlocking ? 'lost' : 'apply';
  }

  private queue(writes: Write[], { merge, expectedRevision }: Submit): void {
    const hall = writes.filter((w) => w.kind === 'hall');
    if (hall.length > 0) this.enqueue({ type: 'plan', keys: ['plan'], writes: hall, merge });

    const byElement = new Map<string, Write[]>();
    const removals: [string, Write[]][] = [];
    for (const write of writes) {
      if (write.kind === 'hall' || write.kind === 'seat') continue;
      const list = byElement.get(write.id);
      if (list) list.push(write);
      else byElement.set(write.id, [write]);
    }
    // Only position and angle: such changes of several elements travel as one bulk move.
    const moving = [...byElement].filter(([, list]) =>
      list.every((w) => w.kind === 'element' && (w.prop === 'position' || w.prop === 'rotation')),
    );
    if (moving.length > 1) {
      for (const [id] of moving) byElement.delete(id);
      this.enqueue({
        type: 'moves',
        keys: moving.map(([id]) => id),
        writes: moving.flatMap(([, list]) => list),
        merge,
      });
    }
    for (const [id, list] of byElement) {
      const [first] = list;
      if (first!.kind === 'exists' && !first!.after) removals.push([id, list]);
      // Creations go one after another: the server counts tables under one lock.
      else {
        const keys = first!.kind === 'exists' ? [CREATE, id] : [id];
        this.enqueue({ type: 'element', keys, writes: list, merge });
      }
    }

    const seats = writes.filter((w) => w.kind === 'seat');
    if (seats.length > 0) {
      // Also the table the server still has them at: a change of ours may be moving them.
      const tables = seats.flatMap((w) =>
        [w.before, w.after, this.assignments.get(w.id)?.seat].flatMap((seat) =>
          seat ? [(seat as SeatRef).elementId] : [],
        ),
      );
      this.enqueue({
        type: 'seats',
        keys: ['seats', ...new Set(tables)],
        writes: seats,
        expectedRevision,
      });
    }
    for (const [id, list] of removals) this.enqueue({ type: 'element', keys: [id], writes: list });
  }

  // --- sending -----------------------------------------------------------------------------

  private enqueue(input: Omit<Job, 'sent' | 'inflight'>): void {
    const slot = `${input.type}:${input.keys.join('|')}`;
    const queued = input.merge ? this.waiting.get(slot) : undefined;
    if (queued && queued.merge === input.merge) {
      queued.writes.push(...input.writes);
      return;
    }
    const job: Job = { ...input, writes: [...input.writes], inflight: false, sent: false };
    this.jobs.add(job);
    if (job.merge) this.waiting.set(slot, job);
    this.guard();
    this.chain(job.keys, async () => {
      if (this.waiting.get(slot) === job) this.waiting.delete(slot);
      try {
        await this.deliver(job);
      } catch (error) {
        this.failed(job, error);
      } finally {
        this.jobs.delete(job);
        this.relink();
        this.guard();
        this.render();
        this.flags();
      }
    });
  }

  private chain(keys: string[], task: () => Promise<void>): void {
    const before = keys.map((key) => this.tails.get(key));
    const next = Promise.all(before).then(task);
    for (const key of keys) this.tails.set(key, next);
  }

  /** Closing the tab warns while anything is unsent, even after the editor was left. */
  private guard(): void {
    const needed = this.jobs.size + this.direct > 0;
    if (needed === this.guarding || typeof window === 'undefined') return;
    this.guarding = needed;
    if (needed) window.addEventListener('beforeunload', warn);
    else window.removeEventListener('beforeunload', warn);
  }

  /** Sends a job, waiting out what passes and building on a co-editor's newer revision. */
  private async deliver(job: Job): Promise<void> {
    const pause = this.quietUntil - this.now();
    if (pause > 0) await this.wait(0, pause);
    for (let attempt = 0; ;) {
      const wasOnline = this.isOnline();
      try {
        if (await this.seatedSince(job)) return;
        const todo = this.outstanding(job);
        if (todo.length === 0) return;
        job.inflight = true;
        await this.perform(job, todo);
        // The server answers again. Access is only given back by a read.
        if (this.unread !== 'no_access') this.unread = 'ok';
        return;
      } catch (error) {
        let failure = classify(error);
        job.inflight = false;
        if (failure.kind === 'stale') {
          const before = this.basis(job);
          this.takeIn(error as ApiError);
          if (this.outstanding(job).length === 0) return;
          // Nothing to build on. The newer state may be our own, from a reply that was lost and
          // that not every refusal carries, so it is read before anyone is blamed.
          const stuck = () => job.expectedRevision !== undefined || this.basis(job) === before;
          if (!stuck()) continue;
          const missed = await this.pull();
          if (missed?.failure.kind === 'retry') failure = missed.failure;
          else {
            if (this.outstanding(job).length === 0) return;
            if (!stuck()) continue;
            throw error;
          }
        } else if (failure.kind !== 'retry') {
          throw error;
        } else if (failure.maybeApplied && (wasOnline || this.isOnline())) {
          // Every request can be repeated: what already arrived is recognised as done.
          job.sent = true;
        }
        job.trouble = failure.link;
        if (failure.afterMs) this.quietUntil = this.now() + failure.afterMs;
        this.relink();
        await this.wait(attempt, failure.afterMs);
        attempt += 1;
      }
    }
  }

  /**
   * Seating leaves a table's revision alone, so the server would not stop an undone addition from
   * unseating guests a co-editor has just put there: it is looked up right before.
   */
  private async seatedSince(job: Job): Promise<boolean> {
    const removal = job.writes.find(
      (w) => !w.refused && w.replay?.direction === 'undo' && w.kind === 'exists' && !w.after,
    );
    if (!removal) return false;
    const missed = await this.pull();
    // Without that look the removal waits.
    if (missed?.failure.kind === 'retry') throw missed.error;
    const taken = [...this.assignments.values()].some((a) => a.seat?.elementId === removal.id);
    if (taken) this.tell(job.writes.filter((w) => !w.refused));
    return taken;
  }

  /**
   * The values of a job that the server does not hold yet. Each is checked once more against
   * what is confirmed now: whatever has changed since it was made is refused here, not sent.
   */
  private outstanding(job: Job): Write[] {
    // A dismissal asks for the seat to stay empty.
    if (job.type === 'dismiss') return composite(job.writes).map((entry) => entry.write);
    // An undo of something that has meanwhile turned out not to be ours to take back.
    this.refuse(
      job.writes.filter(
        (w) => !w.refused && w.replay?.direction === 'undo' && w.replay.of.some(gone),
      ),
    );
    const wanted = () => composite(job.writes.filter((w) => !w.refused));
    this.refuse(wanted().flatMap(({ write, all }) => (this.overtaken(job, write) ? all : [])));
    return wanted().flatMap(({ write, all }) => {
      if (!this.holds(write)) return [write];
      // Never sent and already so: somebody else did the same, and it is theirs.
      if (!job.sent) for (const w of all) w.stale = true;
      return [];
    });
  }

  private overtaken(job: Job, write: Write): boolean {
    if (this.holds(write)) return false;
    if (write.kind === 'hall') return !sameValue(this.plan[write.id], write.before);
    if (write.kind === 'seat') {
      return !sameSeat(this.assignments.get(write.id)?.seat ?? null, write.before);
    }
    if (write.kind === 'exists') return false;
    const base = this.elements.get(write.id);
    if (!base || base.deleted || !sameValue(valueOf(base, write.prop), write.before)) return true;
    const unlocking = job.writes.some(
      (w) => w.kind === 'element' && w.id === write.id && w.prop === 'locked',
    );
    return base.locked && isGeometry(write.prop) && !unlocking;
  }

  private holds(write: Write): boolean {
    if (write.kind === 'hall') return sameValue(this.plan[write.id], write.after);
    if (write.kind === 'seat') {
      return sameSeat(this.assignments.get(write.id)?.seat ?? null, write.after);
    }
    const base = this.elements.get(write.id);
    if (write.kind === 'exists') return write.after === Boolean(base && !base.deleted);
    return Boolean(base && !base.deleted && sameValue(valueOf(base, write.prop), write.after));
  }

  /** What a job builds on: the confirmed state of what it changes. */
  private basis(job: Job): string {
    return JSON.stringify(
      job.writes.map((write) => {
        if (write.kind === 'hall') return this.plan.settingsRevision;
        if (write.kind === 'seat') return this.assignments.get(write.id)?.seat ?? null;
        return this.elements.get(write.id)?.revision;
      }),
    );
  }

  private async perform(job: Job, todo: Write[]): Promise<void> {
    if (job.type === 'seats' || job.type === 'dismiss') {
      const ops = todo.flatMap((w) =>
        w.kind === 'seat' ? [{ guestId: w.id, expect: w.before, to: w.after }] : [],
      );
      const result = await this.adapter.seating!.batch(ops, job.expectedRevision);
      this.latest = Math.max(this.latest, result.revision);
      for (const a of result.assignments) this.assignments.set(a.guestId, a);
      return;
    }
    if (job.type === 'plan') {
      const patch = Object.fromEntries(
        todo.flatMap((w) => (w.kind === 'hall' ? [[w.id, w.after]] : [])),
      ) as PlanPatch;
      const result = await this.adapter.updatePlan(this.plan.settingsRevision, patch);
      this.latest = Math.max(this.latest, result.plan.revision);
      if (result.plan.settingsRevision > this.plan.settingsRevision) this.plan = result.plan;
      return;
    }
    if (job.type === 'moves') {
      const ids = [...new Set(todo.map((w) => w.id))];
      const moves = ids.map((id) => {
        const base = this.elements.get(id)!;
        const next = todo
          .filter((w) => w.id === id)
          .reduce(
            (element, w) => (w.kind === 'element' ? withValue(element, w.prop, w.after) : element),
            base,
          );
        return { id, revision: base.revision, x: next.x, y: next.y, rotation: next.rotation };
      });
      const result = await this.adapter.moveElements(moves);
      this.latest = Math.max(this.latest, result.revision);
      for (const element of result.elements) this.confirmElement(element);
      return;
    }
    const [first] = todo;
    const { id } = first as Extract<Write, { kind: 'exists' | 'element' }>;
    const base = this.elements.get(id);
    let result;
    if (first!.kind === 'exists' && first!.after) {
      // A known id is an undone deletion: the same element comes back and its guests with it.
      result = await (base
        ? this.adapter.restoreElement(id, base.revision)
        : this.adapter.createElement(bodyOf(first!.element)));
    } else {
      if (!base) return;
      result = await (first!.kind === 'exists'
        ? this.adapter.removeElement(id, base.revision)
        : this.adapter.updateElement(id, base.revision, patchOf(base, todo)));
    }
    this.latest = Math.max(this.latest, result.revision);
    this.confirmElement(result.element);
    for (const a of result.assignments) {
      this.renumber(a);
      this.assignments.set(a.guestId, a);
    }
  }

  /** Our own change of a table moved a guest along it: what we know of that seat moves too. */
  private renumber({ guestId, seat }: SeatAssignmentDto): void {
    const old = this.assignments.get(guestId)?.seat;
    if (!old || !seat || old.elementId !== seat.elementId || sameSeat(old, seat)) return;
    const move = (write: Write) => {
      if (write.kind !== 'seat' || write.id !== guestId) return;
      if (sameSeat(write.before, old)) write.before = seat;
      if (sameSeat(write.after, old)) write.after = seat;
    };
    for (const job of this.jobs) job.writes.forEach(move);
    this.history.each(move);
  }

  /** A reply to our own request; a poll may already have brought something newer. */
  private confirmElement(element: ElementDto): void {
    const known = this.elements.get(element.id);
    if (!known || known.revision <= element.revision) this.elements.set(element.id, element);
  }

  // --- what somebody else did ---------------------------------------------------------------

  /** Unsent writes of an element or of a guest's seat; `out` only those a request is carrying. */
  private pendingOn(id: string, kind?: Write['kind'], out = false): Write[] {
    return [...this.jobs].flatMap((job) =>
      out && !job.inflight && !job.sent
        ? []
        : job.writes.filter(
            (w) =>
              !w.refused &&
              w.id === id &&
              (kind ? w.kind === kind : w.kind === 'element' || w.kind === 'exists'),
          ),
    );
  }

  private takeIn(error: ApiError): void {
    const details = error.details as
      | {
          element?: ElementDto;
          elements?: ElementDto[];
          plan?: PlanDto;
          assignments?: SeatAssignmentDto[];
        }
      | undefined;
    const current = details?.element ? [details.element] : (details?.elements ?? []);
    for (const element of current) this.adopt(element);
    if (details?.plan) this.adoptPlan(details.plan);
    for (const a of details?.assignments ?? []) this.adoptAssignment(a);
    this.render();
  }

  /** Takes in an element somebody else may have changed. */
  private adopt(element: ElementDto): void {
    const known = this.elements.get(element.id);
    if (known && known.revision >= element.revision) return;
    this.elements.set(element.id, element);
    if (known) this.theirs(known, element);
  }

  /**
   * Somebody else changed an element. Unsent writes of the values they touched are refused;
   * writes of other values are kept beside theirs.
   */
  private theirs(known: ElementDto, now: ElementDto): void {
    const { id } = now;
    const pending = this.pendingOn(id);
    const removed = now.deleted && !known.deleted;
    const changed: (Prop | 'exists')[] = propsBetween(known, now);
    if (known.deleted !== now.deleted) changed.push('exists');
    // Our own write arriving before its reply is not somebody else's.
    const out = this.pendingOn(id, undefined, true);
    const foreign = changed.filter(
      (prop) =>
        !out.some((w) =>
          w.kind === 'exists'
            ? prop === 'exists' && w.after !== now.deleted
            : w.kind === 'element' && w.prop === prop && sameValue(valueOf(now, w.prop), w.after),
        ),
    );
    if (foreign.length === 0) return;
    // A new type brings a new shape; a removal takes everything with it.
    const overtaken = (prop: Prop) =>
      removed ||
      foreign.includes('exists') ||
      foreign.includes(prop) ||
      (foreign.includes('type') && isGeometry(prop) && prop !== 'position');
    this.history.forget(
      (w) => w.id === id && (w.kind === 'exists' || (w.kind === 'element' && overtaken(w.prop))),
    );
    const locked = now.locked && foreign.includes('locked');
    this.refuse(
      pending.filter((w) => {
        // Both deleted it: ours is simply done.
        if (w.kind === 'exists') return !w.after && !removed;
        if (w.kind !== 'element') return false;
        return overtaken(w.prop) || (locked && isGeometry(w.prop));
      }),
    );
  }

  /** The same for one guest's seat. */
  private adoptAssignment(assignment: SeatAssignmentDto): void {
    const { guestId } = assignment;
    const old = this.assignments.get(guestId) ?? unseated(guestId);
    if (sameAssignment(old, assignment)) return;
    this.assignments.set(guestId, assignment);
    if (sameSeat(old.seat, assignment.seat)) return;
    const ours = this.pendingOn(guestId, 'seat', true).some(
      (w) => w.kind === 'seat' && sameSeat(w.after, assignment.seat),
    );
    // A table we are changing moves or unseats its guests itself.
    const sideEffect = [old.seat, assignment.seat, assignment.displacedFrom].some(
      (seat) => seat && this.pendingOn(seat.elementId, undefined, true).length > 0,
    );
    if (ours || sideEffect) return;
    this.history.forget((w) => w.kind === 'seat' && w.id === guestId);
    this.refuse(this.pendingOn(guestId, 'seat'));
  }

  private adoptPlan(plan: PlanDto): void {
    const known = this.plan;
    if (plan.settingsRevision <= known.settingsRevision) return;
    this.plan = plan;
    const hall = (job: Job) => job.writes.filter((w) => !w.refused && w.kind === 'hall');
    const pending = [...this.jobs].flatMap(hall);
    const out = [...this.jobs].flatMap((job) => (job.inflight || job.sent ? hall(job) : []));
    const theirs = HALL_FIELDS.filter(
      (field: HallField) =>
        !sameValue(known[field], plan[field]) &&
        !out.some((w) => w.id === field && sameValue(w.after, plan[field])),
    );
    if (theirs.length === 0) return;
    this.history.forget((w) => w.kind === 'hall' && theirs.includes(w.id));
    this.refuse(pending.filter((w) => theirs.includes(w.id as HallField)));
  }

  // --- refusing ------------------------------------------------------------------------------

  /** Takes writes out, with the rest of the same action on the same thing, and says so. */
  private refuse(writes: readonly Write[]): void {
    if (writes.length === 0) return;
    // An undo gives back whatever it still can, value by value.
    const together = (a: Write, b: Write) =>
      a.intent === b.intent &&
      a.kind === b.kind &&
      (a.kind === 'seat' || (b.replay ? a === b : a.id === b.id));
    const all = [...this.jobs].flatMap((job) =>
      job.writes.filter((w) => !w.refused && writes.some((lost) => together(lost, w))),
    );
    this.tell(all);
  }

  private tell(writes: readonly Write[]): void {
    for (const write of writes) {
      write.refused = true;
      // What a refused undo would have taken back now belongs to whoever was faster.
      for (const original of write.replay?.of ?? []) original.stale = true;
    }
    const replays = writes.filter((w) => w.replay);
    const own = writes.filter((w) => !w.replay);
    if (replays.length > 0) {
      const intent = replays[0]!.intent;
      const rest = [...this.jobs].some((job) =>
        job.writes.some((w) => w.intent === intent && !w.refused),
      );
      this.emit({ kind: 'replay_conflict', ...(rest && { partial: true }) });
    }
    const guestIds = own.flatMap((w) => (w.kind === 'seat' ? [w.id] : []));
    if (guestIds.length > 0) this.emit({ kind: 'seats_conflict', guestIds });
    if (own.some((w) => w.kind === 'hall')) this.emit({ kind: 'plan_conflict' });
    const told = new Set<string>();
    for (const write of own) {
      if (write.kind === 'seat' || write.kind === 'hall' || told.has(write.id)) continue;
      told.add(write.id);
      const element =
        this.elements.get(write.id) ??
        this.state.elements[write.id] ??
        (write.kind === 'exists' ? write.element : undefined);
      if (element) this.emit({ kind: 'conflict', element, intent: write.intent });
    }
  }

  /** The server would not take a job at all. */
  private failed(job: Job, error: unknown): void {
    const rest = job.writes.filter((w) => !w.refused);
    if (classify(error).kind === 'stale') {
      this.tell(rest);
      void this.poll();
      return;
    }
    for (const write of rest) {
      write.refused = true;
      for (const original of write.replay?.of ?? []) original.stale = true;
    }
    // Nothing more can be done to an element that was never created.
    const never = new Set(
      rest.flatMap((w) =>
        w.kind === 'exists' && w.after && !this.elements.has(w.id) ? [w.id] : [],
      ),
    );
    for (const other of this.jobs) {
      for (const write of other.writes) if (never.has(write.id)) write.refused = true;
    }
    this.history.forget((w) => never.has(w.id));
    this.store.setState({ failed: true });
    this.emit({ kind: 'error', error });
    // What the server holds now is unknown, so ask it.
    void this.reload();
  }

  /** A request outside the queue (rules, releasing seats). */
  private async request(
    conflict: 'rules_conflict' | 'seats_conflict',
    run: () => Promise<void>,
  ): Promise<boolean> {
    this.direct += 1;
    this.guard();
    this.store.setState({ pending: this.jobs.size + this.direct });
    try {
      await run();
      return true;
    } catch (error) {
      const failure = classify(error);
      if (failure.kind === 'retry') this.missed(failure);
      if (failure.kind === 'stale') {
        this.emit(
          conflict === 'rules_conflict' ? { kind: conflict } : { kind: conflict, guestIds: [] },
        );
        void this.reload();
      } else this.emit({ kind: 'error', error });
      return false;
    } finally {
      this.direct -= 1;
      this.guard();
      this.store.setState({ pending: this.jobs.size + this.direct });
    }
  }

  private flags(): void {
    this.store.setState({ canUndo: this.history.canUndo, canRedo: this.history.canRedo });
  }

  private emit(notice: Notice): void {
    for (const listener of this.listeners) listener(notice);
  }
}

const CREATE = 'create';

/** A write that is no longer the person's own: refused, or since changed by somebody else. */
const gone = (write: Write) => Boolean(write.refused || write.stale);

const warn = (event: BeforeUnloadEvent) => event.preventDefault();

/** The given record with every unchanged entry, or the whole of it, kept as the same object. */
function kept<T>(old: Record<string, T>, next: Record<string, T>): Record<string, T> {
  let same = Object.keys(old).length === Object.keys(next).length;
  for (const [id, value] of Object.entries(next)) {
    if (old[id] === value) continue;
    if (sameValue(old[id], value)) next[id] = old[id]!;
    else same = false;
  }
  return same ? old : next;
}

/** The request for the changed values of one element. */
function patchOf(base: ElementDto, todo: readonly Write[]): ElementPatch {
  const patch: Record<string, unknown> = {};
  for (const write of todo) {
    if (write.kind !== 'element') continue;
    const { prop, after } = write;
    if (prop === 'position' || prop === 'type') Object.assign(patch, after);
    else if (prop.startsWith('param:')) {
      patch.shapeParams = {
        // A new type starts from its own parameters.
        ...('type' in patch ? null : base.shapeParams),
        ...(patch.shapeParams as object | undefined),
        [prop.slice(6)]: after,
      };
    } else patch[prop] = after;
  }
  const reshaped = ['type', 'w', 'h', 'shapeParams'].some((field) => field in patch);
  // Without a seat count the server picks its own, which is not the one on the screen.
  if (reshaped && !('seatCount' in patch) && isTableType(base.type)) {
    const next = { ...base, ...patch } as ElementDto;
    patch.seatCount = Math.min(base.seatCount, maxSeats(next));
  }
  return patch as ElementPatch;
}

const bodyOf = (element: ElementDto): CreateElementBody => {
  const { revision: _, deleted: __, ...body } = element;
  return body as CreateElementBody;
};

export type { RuleBody };
