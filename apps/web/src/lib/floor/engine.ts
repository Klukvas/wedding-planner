/**
 * The plan as the editor sees it. Every change shows at once, is queued per element and sent
 * with the last confirmed revision; what the server confirms is kept apart (`base`), so a refused
 * or remotely changed element can always fall back to it. Co-editors are followed by polling.
 */
import type {
  ElementDto,
  FloorPayloadDto,
  PlanDto,
  SeatingGuestDto,
  SeatingLimitsDto,
} from '@wp/core/contracts/floor';
import type { RuleDto, SeatAssignmentDto } from '@wp/core/contracts/seating';
import { isTableType } from '@wp/core/floor';
import { sameSeat, type SeatOp, type SeatRef } from '@wp/core/seating';
import { applyPatches, enablePatches, freeze, produceWithPatches, type Draft } from 'immer';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { ApiError } from '../api/error';
import type { CreateElementBody, ElementPatch, FloorAdapter, PlanPatch, RuleBody } from './adapter';
import {
  changesBetween,
  diffDoc,
  HALL_FIELDS,
  isMove,
  sameValue,
  type Command,
  type Doc,
  type ElementChanges,
  type ElementField,
} from './doc';
import { History } from './history';

enablePatches();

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
  offline: boolean;
  failed: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export type Notice =
  | { kind: 'conflict'; element: ElementDto }
  | { kind: 'remote'; ids: string[] }
  | { kind: 'seats_conflict' }
  | { kind: 'plan_conflict' }
  | { kind: 'rules_conflict' }
  | { kind: 'error'; error: unknown };

export interface EngineOptions {
  isOnline?: () => boolean;
  /** Resolves when it is worth trying again. */
  wait?: (attempt: number) => Promise<void>;
  now?: () => number;
}

interface Job {
  /** Jobs sharing a key are sent one after another. */
  keys: string[];
  /** What counts as unconfirmed while the job lives: elements, guests or the hall. */
  owned: string[];
  /** Set while the job waits, so that a later change of the same thing can join it. */
  merge?: string;
  /** What is still to be sent: a change somebody else has overtaken is taken out. */
  commands: Command[];
  expectedRevision?: number;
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

const held = (a: SeatAssignmentDto | undefined): a is SeatAssignmentDto =>
  Boolean(a && (a.seat || a.displacedFrom));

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
  private readonly elements = new Map<string, ElementDto>();
  private readonly assignments = new Map<string, SeatAssignmentDto>();
  private plan: PlanDto;
  private cursor: number;
  private readonly pending = new Map<string, number>();
  private readonly jobs = new Set<Job>();
  /** Elements sent for creation and not yet confirmed. */
  private readonly creating = new Set<string>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly waiting = new Map<string, Job>();
  private readonly listeners = new Set<(notice: Notice) => void>();
  private polling: Promise<void> | null = null;
  private disposed = false;
  private readonly isOnline: () => boolean;
  private readonly wait: (attempt: number) => Promise<void>;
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
      ((attempt) =>
        new Promise((resolve) => setTimeout(resolve, Math.min(8000, 500 * 2 ** attempt))));
    this.now = options.now ?? Date.now;
    this.plan = payload.plan;
    this.cursor = payload.plan.revision;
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
      offline: false,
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

  get state(): EngineState {
    return this.store.getState();
  }

  /** Resolves when nothing is on its way. */
  async settled(): Promise<void> {
    for (;;) {
      const tails = [...this.tails.values()];
      await Promise.all(tails);
      if ([...this.tails.values()].every((tail) => tails.includes(tail))) return;
    }
  }

  // --- user actions ------------------------------------------------------------------------

  /** One undoable step. `merge` folds repeated nudges or steppers into one. */
  change(recipe: (doc: Draft<Doc>) => void, options: { merge?: string } = {}): void {
    if (!this.state.canWrite) return;
    const doc = this.doc();
    const [next, forward, backward] = produceWithPatches(doc, recipe);
    if (forward.length === 0) return;
    const commands = diffDoc(doc, next);
    if (commands.length === 0) return;
    this.history.push({ forward, backward, merge: options.merge, at: this.now() });
    this.apply(next, commands, options.merge);
  }

  /**
   * Applies what a drag or a handle did to elements it picked up as `seen`. An element whose
   * dragged properties somebody has changed since then stays as it is now, with a notice.
   */
  commitGesture(
    seen: readonly ElementDto[],
    results: readonly ElementDto[],
    fields: readonly ElementField[],
  ): void {
    const overtaken: ElementDto[] = [];
    this.change((doc) => {
      seen.forEach((from, i) => {
        const current = this.state.elements[from.id];
        if (!current || fields.some((field) => !sameValue(current[field], from[field]))) {
          overtaken.push(current ?? from);
          return;
        }
        const target = doc.elements[from.id]! as unknown as Record<string, unknown>;
        for (const field of fields) {
          if (!sameValue(from[field], results[i]![field])) target[field] = results[i]![field];
        }
      });
    });
    for (const element of overtaken) this.emit({ kind: 'conflict', element });
  }

  /** Applies an autoseat proposal; refused if anything changed since it was computed. */
  applyProposal(ops: readonly SeatOp[], expectedRevision: number): void {
    const doc = this.doc();
    const [next, forward, backward] = produceWithPatches(doc, (draft) => {
      for (const op of ops) {
        if (op.to) draft.seats[op.guestId] = op.to;
        else delete draft.seats[op.guestId];
      }
    });
    if (forward.length === 0) return;
    this.history.push({ forward, backward, at: this.now() });
    this.apply(next, diffDoc(doc, next), undefined, expectedRevision);
  }

  undo(): void {
    this.replay(this.history.undo());
  }

  redo(): void {
    this.replay(this.history.redo());
  }

  /** Forgets a "lost their seat" entry. */
  dismissLost(guestId: string): void {
    this.enqueue({
      keys: ['seats'],
      commands: [{ kind: 'seats', ops: [{ guestId, expect: null, to: null }] }],
    });
    this.setAssignment(unseated(guestId));
  }

  async releaseDeclined(): Promise<void> {
    await this.direct('seats_conflict', async () => {
      const result = await this.adapter.seating!.releaseDeclined();
      this.confirmAssignments(result.assignments);
    });
  }

  async saveRule(body: RuleBody, ruleId?: string): Promise<boolean> {
    return this.direct('rules_conflict', async () => {
      const seating = this.adapter.seating!;
      const current = ruleId ? this.state.rules[ruleId] : undefined;
      const { rule } = current
        ? await seating.updateRule(current.id, current.revision, body)
        : await seating.createRule(body);
      this.store.setState((s) => ({ rules: { ...s.rules, [rule.id]: rule } }));
    });
  }

  async removeRule(ruleId: string): Promise<boolean> {
    return this.direct('rules_conflict', async () => {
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

  /** The size of the hall and its grid; one undoable step like any other. */
  updatePlan(patch: PlanPatch): void {
    this.change((doc) => {
      Object.assign(doc.hall, patch);
    });
  }

  // --- following the server ----------------------------------------------------------------

  poll(): Promise<void> {
    this.polling ??= this.pull().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  async reload(): Promise<void> {
    const payload = await this.adapter.load().catch(() => null);
    if (payload && !this.disposed) this.replace(payload);
  }

  /** After a version restore nothing of the old history applies. */
  forgetHistory(): void {
    this.history.clear();
    this.flags();
  }

  private async pull(): Promise<void> {
    let changes;
    try {
      changes = await this.adapter.changes(this.cursor);
    } catch (error) {
      if (error instanceof ApiError && (error.code === 'network' || error.status >= 500)) {
        this.store.setState({ offline: true });
      }
      return;
    }
    if (this.disposed) return;
    this.store.setState({ offline: false });

    this.adoptPlan(changes.plan);

    const remote: string[] = [];
    let skipped = false;
    for (const element of changes.elements) {
      const known = this.elements.get(element.id);
      if (known && known.revision >= element.revision) continue;
      // Our own creation may arrive here before its reply; the reply settles it.
      if (!known && this.creating.has(element.id)) {
        skipped = true;
        continue;
      }
      const ours = this.pending.has(element.id);
      this.adopt(element);
      if (ours) continue;
      remote.push(element.id);
      this.show(element.id);
    }
    if (remote.length > 0) this.history.drop('elements', remote);

    let unknown = false;
    const moved: string[] = [];
    for (const assignment of changes.assignments) {
      const { guestId } = assignment;
      if (!this.state.guests[guestId]) unknown = true;
      if (sameAssignment(this.assignments.get(guestId) ?? unseated(guestId), assignment)) continue;
      this.assignments.set(guestId, assignment);
      if (this.pending.has(guestKey(guestId))) continue;
      moved.push(guestId);
      this.showAssignment(guestId);
    }
    if (moved.length > 0) this.history.drop('seats', moved);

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

    // Whatever was passed over is asked for again next time.
    if (!skipped) this.cursor = changes.revision;
    this.flags();
    if (remote.length > 0) this.emit({ kind: 'remote', ids: remote });

    // Answers do not move the revision: compare who declined with what we show.
    const declined = new Set(changes.declinedSeated);
    const { guests, assignments } = this.state;
    const stale = Object.keys(assignments).some(
      (id) => (guests[id]?.rsvp === 'declined') !== declined.has(id),
    );
    if (unknown || stale) await this.reload();
  }

  private replace(payload: FloorPayloadDto): void {
    this.adoptPlan(payload.plan);
    this.cursor = payload.plan.revision;
    const elements = indexById(payload.elements);
    const assignments = Object.fromEntries(payload.assignments.map((a) => [a.guestId, a]));
    // Keep tombstones: undoing a deletion needs their revision.
    for (const [id, element] of this.elements) {
      if (elements[id] || element.deleted) continue;
      const gone = { ...element, deleted: true };
      this.elements.set(id, gone);
      if (this.pending.has(id)) this.yieldTo(element, gone);
    }
    for (const element of payload.elements) this.adopt(element);
    this.assignments.clear();
    for (const a of payload.assignments) this.assignments.set(a.guestId, a);

    this.store.setState((s) => {
      for (const [id, element] of Object.entries(s.elements)) {
        if (this.pending.has(id)) elements[id] = element;
      }
      for (const id of Object.keys(elements)) {
        if (this.pending.has(id) && !s.elements[id]) delete elements[id];
      }
      for (const [id, a] of Object.entries(s.assignments)) {
        if (this.pending.has(guestKey(id))) assignments[id] = a;
      }
      return {
        plan: this.pending.has('plan') ? s.plan : payload.plan,
        elements: freeze(elements, true),
        guests: indexById(payload.guests),
        households: Object.fromEntries(payload.households.map((h) => [h.id, h.name])),
        assignments,
        rules: indexById(payload.rules),
        limits: payload.limits,
        otherTables: Math.max(
          0,
          payload.limits.tables - payload.elements.filter((e) => isTableType(e.type)).length,
        ),
        canWrite: payload.canWrite,
      };
    });
  }

  // --- local application -------------------------------------------------------------------

  private doc(): Doc {
    const { plan, elements, assignments } = this.state;
    const hall = { widthCm: plan.widthCm, heightCm: plan.heightCm, gridCm: plan.gridCm };
    return freeze({ hall, elements, seats: seatsOfAssignments(assignments) }, true);
  }

  private replay(patches: ReturnType<History['undo']>): void {
    if (!patches || !this.state.canWrite) return this.flags();
    const doc = this.doc();
    let next: Doc;
    try {
      next = applyPatches(doc, patches);
    } catch {
      // The step speaks of something that is no longer there.
      return this.flags();
    }
    this.apply(next, diffDoc(doc, next));
  }

  private apply(next: Doc, commands: Command[], merge?: string, expectedRevision?: number): void {
    const current = this.state;
    const assignments = { ...current.assignments };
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
    for (const command of commands) {
      if (command.kind === 'seats') {
        for (const op of command.ops) {
          if (op.to) {
            assignments[op.guestId] = { guestId: op.guestId, seat: op.to, displacedFrom: null };
          } else delete assignments[op.guestId];
        }
      } else if (command.kind === 'remove') {
        displace(current.elements[command.id]!, 0);
      } else if (command.kind === 'update') {
        const count = command.changes.seatCount;
        const element = current.elements[command.id]!;
        if (count !== undefined && count < element.seatCount) displace(element, count);
      }
    }
    this.store.setState((s) => ({
      plan: { ...s.plan, ...next.hall },
      elements: next.elements,
      assignments,
      failed: false,
    }));
    for (const command of commands) {
      if (command.kind === 'add' && !this.elements.has(command.element.id)) {
        this.creating.add(command.element.id);
      }
    }

    const moves = commands.filter((c) => c.kind === 'update' && isMove(c.changes));
    const grouped = moves.length > 1 ? moves : [];
    if (grouped.length > 0) {
      this.enqueue({
        keys: grouped.map((c) => (c as { id: string }).id),
        commands: grouped,
        merge,
      });
    }
    for (const command of commands) {
      if (grouped.includes(command)) continue;
      if (command.kind === 'plan') {
        this.enqueue({ keys: ['plan'], commands: [command] });
      } else if (command.kind === 'seats') {
        const tables = command.ops.flatMap((op) => (op.to ? [op.to.elementId] : []));
        this.enqueue({
          keys: ['seats', ...new Set(tables)],
          commands: [command],
          expectedRevision,
        });
      } else {
        // Creations go one after another: the server counts tables under one lock.
        const keys = command.kind === 'add' ? [CREATE, command.element.id] : [command.id];
        this.enqueue({ keys, commands: [command], merge });
      }
    }
    this.flags();
  }

  // --- sending -----------------------------------------------------------------------------

  private enqueue(input: Omit<Job, 'owned'>): void {
    const slot = input.keys.join('|');
    const queued = input.merge ? this.waiting.get(slot) : undefined;
    if (queued && queued.merge === input.merge && foldInto(queued, input.commands)) return;
    const job: Job = { ...input, owned: ownedBy(input.commands) };
    const created = input.commands.flatMap((c) => (c.kind === 'add' ? [c.element.id] : []));
    job.owned.forEach((key) => this.count(key, 1));
    this.jobs.add(job);
    if (job.merge) this.waiting.set(slot, job);
    this.chain(job.keys, async () => {
      if (this.waiting.get(slot) === job) this.waiting.delete(slot);
      try {
        await this.deliver(job);
      } catch (error) {
        this.refused(job, error);
      } finally {
        this.jobs.delete(job);
        for (const id of created) this.creating.delete(id);
        job.owned.forEach((key) => this.count(key, -1));
        for (const key of job.owned) {
          if (this.pending.has(key)) continue;
          if (key === PLAN) this.store.setState({ plan: this.plan });
          else if (key.startsWith(GUEST)) this.showAssignment(key.slice(GUEST.length));
          else this.show(key);
        }
      }
    });
  }

  private chain(keys: string[], task: () => Promise<void>): void {
    const before = keys.map((key) => this.tails.get(key));
    const next = Promise.all(before).then(task);
    for (const key of keys) this.tails.set(key, next);
  }

  private count(key: string, delta: number): void {
    const value = (this.pending.get(key) ?? 0) + delta;
    if (value > 0) this.pending.set(key, value);
    else this.pending.delete(key);
    let total = 0;
    for (const n of this.pending.values()) total += n;
    this.store.setState({ pending: total });
  }

  /** Waits out a lost connection; any other failure is the caller's to handle. */
  private async send<T>(request: () => Promise<T>, retry = true): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = await request();
        this.store.setState({ offline: false });
        return result;
      } catch (error) {
        const lost = error instanceof ApiError && error.code === 'network';
        // A request that may have arrived is only repeated when repeating cannot duplicate.
        if (!lost || (!retry && this.isOnline())) throw error;
        if (this.isOnline() && attempt >= 3) throw error;
        this.store.setState({ offline: true });
        await this.wait(attempt);
      }
    }
  }

  /** Sends a job; refused for changes that do not touch ours, it is sent again on top of them. */
  private async deliver(job: Job): Promise<void> {
    while (job.commands.length > 0) {
      const before = this.basis(job);
      try {
        await this.perform(job);
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'stale_version') throw error;
        if (job.commands.some((c) => c.kind === 'seats')) throw error;
        this.takeIn(error);
        this.dropDone(job);
        // Nothing has changed that another attempt could build on.
        if (job.commands.length > 0 && this.basis(job) === before) throw error;
      }
    }
  }

  /** What a job builds on: the confirmed revisions of what it changes. */
  private basis(job: Job): string {
    return job.commands
      .map((command) => {
        if (command.kind === 'plan') return this.plan.settingsRevision;
        return this.elements.get(targetOf(command) ?? '')?.revision;
      })
      .join();
  }

  private takeIn(error: ApiError): void {
    const details = error.details as
      { element?: ElementDto; elements?: ElementDto[]; plan?: PlanDto } | undefined;
    const current = details?.element ? [details.element] : (details?.elements ?? []);
    for (const element of current) this.adopt(element);
    if (details?.plan) this.adoptPlan(details.plan);
  }

  /** The server already holds some of it: an earlier attempt arrived and only its reply was lost. */
  private dropDone(job: Job): void {
    const count = job.commands.length;
    job.commands = job.commands.filter((command) => {
      if (command.kind === 'plan') {
        return HALL_FIELDS.some(
          (f) => f in command.patch && command.patch[f] !== (this.plan[f] as number),
        );
      }
      const base = this.elements.get(targetOf(command) ?? '');
      if (!base) return true;
      if (command.kind === 'remove') return !base.deleted;
      if (command.kind === 'add') return base.deleted;
      if (command.kind !== 'update' || base.deleted) return true;
      const changes = command.changes;
      return (Object.keys(changes) as ElementField[]).some(
        (field) => !sameValue(changes[field], base[field]),
      );
    });
    // Its effect on seats comes with the next poll.
    if (job.commands.length < count) void this.poll();
  }

  private async perform(job: Job): Promise<void> {
    const [first] = job.commands;
    if (!first) return;
    if (first.kind === 'seats') {
      const ops = first.ops.map(({ guestId, expect, to }) => ({ guestId, expect, to }));
      const result = await this.send(() => this.adapter.seating!.batch(ops, job.expectedRevision));
      this.confirmAssignments(result.assignments);
      return;
    }
    if (first.kind === 'plan') {
      const sent = this.plan.settingsRevision;
      const patch = { ...first.patch } as PlanPatch;
      const result = await this.send(() => this.adapter.updatePlan(sent, patch));
      if (result.plan.settingsRevision > this.plan.settingsRevision) this.plan = result.plan;
      return;
    }
    if (job.commands.length > 1) {
      const moves = job.commands.map((command) => {
        const { id, changes } = command as Extract<Command, { kind: 'update' }>;
        const base = this.elements.get(id)!;
        return {
          id,
          revision: base.revision,
          x: changes.x ?? base.x,
          y: changes.y ?? base.y,
          rotation: changes.rotation ?? base.rotation,
        };
      });
      const result = await this.send(() => this.adapter.moveElements(moves));
      for (const element of result.elements) this.confirmElement(element);
      return;
    }
    if (first.kind === 'add') return this.add(first.element);
    const { id } = first;
    const base = this.elements.get(id);
    if (!base) return;
    const result = await this.send(() =>
      first.kind === 'remove'
        ? this.adapter.removeElement(id, base.revision)
        : this.adapter.updateElement(id, base.revision, first.changes as ElementPatch),
    );
    this.confirmElement(result.element);
    this.confirmAssignments(result.assignments);
  }

  private async add(element: ElementDto): Promise<void> {
    const { id } = element;
    const known = this.elements.get(id);
    // A known id is an undone deletion: the same element comes back and its guests with it.
    const result = await this.send(() =>
      known
        ? this.adapter.restoreElement(id, known.revision)
        : this.adapter.createElement(bodyOf(element)),
    );
    this.confirmElement(result.element);
    this.confirmAssignments(result.assignments);
  }

  /** A reply to our own request; a poll may already have brought something newer. */
  private confirmElement(element: ElementDto): void {
    const known = this.elements.get(element.id);
    if (!known || known.revision <= element.revision) this.elements.set(element.id, element);
  }

  /** Takes in an element somebody else may have changed. */
  private adopt(element: ElementDto): void {
    const known = this.elements.get(element.id);
    if (known && known.revision >= element.revision) return;
    this.elements.set(element.id, element);
    if (known && this.pending.has(element.id)) this.yieldTo(known, element);
  }

  /**
   * Somebody changed an element we have unsent changes of. Where they touched what we were going
   * to write, theirs stands and we say so; changes of other properties are kept side by side.
   */
  private yieldTo(known: ElementDto, now: ElementDto): void {
    const { id } = now;
    const mine = [...this.jobs].flatMap((job) => job.commands.filter((c) => targetOf(c) === id));
    if (mine.length === 0) return;
    const theirs = Object.keys(changesBetween(known, now)) as ElementField[];
    const removing = mine.some((c) => c.kind === 'remove');
    const written = (field: ElementField) =>
      mine.flatMap((c) => {
        if (c.kind === 'update' && field in c.changes) return [c.changes[field]];
        return c.kind === 'add' ? [c.element[field]] : [];
      });
    const foreign = (field: ElementField) =>
      !written(field).some((value) => sameValue(value, now[field]));
    const overtaken = removing
      ? !now.deleted && theirs.some(foreign)
      : now.deleted
        ? !known.deleted
        : theirs.some(
            (field) => together(field).some((f) => written(f).length > 0) && foreign(field),
          );
    // What somebody else touched is no longer ours to undo.
    if (overtaken || theirs.some(foreign) || (now.deleted && !removing)) {
      this.history.drop('elements', [id]);
      this.flags();
    }
    if (!overtaken) return;
    for (const job of this.jobs) job.commands = job.commands.filter((c) => targetOf(c) !== id);
    this.show(id);
    // Guests we had moved off the table locally are still where the server has them.
    for (const guestId of Object.keys(this.state.assignments)) {
      if (!this.pending.has(guestKey(guestId))) this.showAssignment(guestId);
    }
    this.emit({ kind: 'conflict', element: now });
  }

  /** The same for the size of the hall and the grid, field by field. */
  private adoptPlan(plan: PlanDto): void {
    const known = this.plan;
    if (plan.settingsRevision <= known.settingsRevision) return;
    this.plan = plan;
    const theirs = HALL_FIELDS.filter((field) => known[field] !== plan[field]);
    const commands = [...this.jobs].flatMap((job) => job.commands.filter((c) => c.kind === 'plan'));
    const lost = theirs.filter((field) => {
      const written = commands.filter((c) => field in c.patch).map((c) => c.patch[field]);
      return written.length > 0 && !written.includes(plan[field]);
    });
    if (theirs.length > 0) this.history.drop('hall', theirs);
    for (const job of this.jobs) {
      for (const command of job.commands) {
        if (command.kind === 'plan') for (const field of lost) delete command.patch[field];
      }
      job.commands = job.commands.filter(
        (c) => c.kind !== 'plan' || Object.keys(c.patch).length > 0,
      );
    }
    const mine = Object.assign(
      {},
      ...[...this.jobs].flatMap((job) =>
        job.commands.flatMap((c) => (c.kind === 'plan' ? [c.patch] : [])),
      ),
    ) as Partial<PlanDto>;
    this.store.setState({ plan: { ...plan, ...mine } });
    this.flags();
    if (lost.length > 0) this.emit({ kind: 'plan_conflict' });
  }

  private refused(job: Job, error: unknown): void {
    const elementIds = job.commands.flatMap((c) => targetOf(c) ?? []);
    const seatOps = job.commands.flatMap((c) => (c.kind === 'seats' ? c.ops : []));
    const resized = job.commands.some((c) => c.kind === 'plan');
    if (seatOps.length > 0) {
      this.history.drop(
        'seats',
        seatOps.map((op) => op.guestId),
      );
    } else if (resized) this.history.drop('hall', HALL_FIELDS);
    else this.history.drop('elements', elementIds);

    const api = error instanceof ApiError ? error : null;
    if (api?.code === 'stale_version' || api?.code === 'seat_taken') {
      this.takeIn(api);
      const current = (api.details as { assignments?: SeatAssignmentDto[] } | undefined)
        ?.assignments;
      for (const a of current ?? []) this.assignments.set(a.guestId, a);
      for (const a of current ?? []) this.showAssignment(a.guestId);
      // Refused although the server holds exactly what we asked for: only the reply was lost.
      const done =
        seatOps.length > 0 &&
        current !== undefined &&
        seatOps.every((op) => sameSeat(op.to, this.assignments.get(op.guestId)?.seat ?? null));
      if (seatOps.length > 0) {
        if (!done) this.emit({ kind: 'seats_conflict' });
      } else if (resized) this.emit({ kind: 'plan_conflict' });
      else {
        for (const id of elementIds) {
          const element = this.elements.get(id);
          if (element) this.emit({ kind: 'conflict', element });
        }
      }
      this.flags();
      void this.poll();
      return;
    }
    this.fail(error);
    // What the server holds now is unknown, so ask it.
    void this.reload();
  }

  private fail(error: unknown): void {
    this.store.setState({ failed: true });
    this.emit({ kind: 'error', error });
    this.flags();
  }

  /** A request outside the queue (rules, releasing seats). */
  private async direct(
    conflict: 'rules_conflict' | 'seats_conflict',
    run: () => Promise<void>,
  ): Promise<boolean> {
    this.count('direct', 1);
    try {
      await run();
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'stale_version') {
        this.emit({ kind: conflict });
        void this.reload();
      } else this.emit({ kind: 'error', error });
      return false;
    } finally {
      this.count('direct', -1);
    }
  }

  private confirmAssignments(list: readonly SeatAssignmentDto[]): void {
    for (const a of list) {
      this.assignments.set(a.guestId, a);
      if (!this.pending.has(guestKey(a.guestId))) this.showAssignment(a.guestId);
    }
  }

  private setAssignment(a: SeatAssignmentDto): void {
    this.store.setState((s) => {
      const assignments = { ...s.assignments };
      if (a.seat || a.displacedFrom) assignments[a.guestId] = a;
      else delete assignments[a.guestId];
      return { assignments };
    });
  }

  private showAssignment(guestId: string): void {
    const base = this.assignments.get(guestId) ?? unseated(guestId);
    const shown = this.state.assignments[guestId] ?? unseated(guestId);
    if (!sameAssignment(shown, base) || (held(base) && !this.state.assignments[guestId])) {
      this.setAssignment(base);
    }
  }

  /** Shows the confirmed state of an element. */
  private show(id: string): void {
    const base = this.elements.get(id);
    this.store.setState((s) => {
      if (!base || base.deleted) {
        if (!s.elements[id]) return {};
        const elements = { ...s.elements };
        delete elements[id];
        return { elements: freeze(elements, true) };
      }
      if (s.elements[id] === base) return {};
      return { elements: freeze({ ...s.elements, [id]: base }, true) };
    });
  }

  private flags(): void {
    this.store.setState({ canUndo: this.history.canUndo, canRedo: this.history.canRedo });
  }

  private emit(notice: Notice): void {
    for (const listener of this.listeners) listener(notice);
  }
}

const CREATE = 'create';
const PLAN = 'plan';
const GUEST = 'guest:';
const guestKey = (id: string) => `${GUEST}${id}`;

/** The element a command changes, if it changes one. */
const targetOf = (command: Command): string | null =>
  command.kind === 'add'
    ? command.element.id
    : command.kind === 'update' || command.kind === 'remove'
      ? command.id
      : null;

const ownedBy = (commands: readonly Command[]): string[] =>
  commands.flatMap((command) => {
    if (command.kind === 'seats') return command.ops.map((op) => guestKey(op.guestId));
    return command.kind === 'plan' ? [PLAN] : [targetOf(command)!];
  });

/** A position is one thing: two halves of two moves would put the table where nobody did. */
const together = (field: ElementField): ElementField[] =>
  field === 'x' || field === 'y' ? ['x', 'y'] : [field];

/** A repeated nudge or stepper click joins the update still waiting, when it is for the same. */
function foldInto(job: Job, commands: readonly Command[]): boolean {
  const changesOf = (command: Command) =>
    commands.find((c) => c.kind === 'update' && c.id === targetOf(command));
  if (job.commands.length !== commands.length) return false;
  if (!job.commands.every((c) => c.kind === 'update' && changesOf(c))) return false;
  job.commands = job.commands.map((command) => {
    const next = changesOf(command);
    return command.kind === 'update' && next?.kind === 'update'
      ? { ...command, changes: { ...command.changes, ...next.changes } }
      : command;
  });
  return true;
}

const bodyOf = (element: ElementDto): CreateElementBody => {
  const { revision: _, deleted: __, ...body } = element;
  return body as CreateElementBody;
};

export type { ElementChanges, RuleBody };
