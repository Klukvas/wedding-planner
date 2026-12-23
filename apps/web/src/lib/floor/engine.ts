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
import { diffDoc, isMove, type Command, type Doc, type ElementChanges } from './doc';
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
  keys: string[];
  epochs: number[];
  /** Set while the job waits, so that a later change of the same thing can join it. */
  merge?: string;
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
  private readonly epoch = new Map<string, number>();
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

  /** Replies arriving after the returned function ran are dropped. */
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
    await this.direct(async () => {
      const result = await this.adapter.seating!.releaseDeclined();
      this.confirmAssignments(result.assignments);
    });
  }

  async saveRule(body: RuleBody, ruleId?: string): Promise<boolean> {
    return this.direct(async () => {
      const seating = this.adapter.seating!;
      const current = ruleId ? this.state.rules[ruleId] : undefined;
      const { rule } = current
        ? await seating.updateRule(current.id, current.revision, body)
        : await seating.createRule(body);
      this.store.setState((s) => ({ rules: { ...s.rules, [rule.id]: rule } }));
    });
  }

  async removeRule(ruleId: string): Promise<boolean> {
    return this.direct(async () => {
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

  updatePlan(patch: PlanPatch): void {
    if (!this.state.canWrite) return;
    this.store.setState((s) => ({ plan: { ...s.plan, ...patch } as PlanDto }));
    this.count('plan', 1);
    this.chain(['plan'], async () => {
      try {
        const result = await this.send(() =>
          this.adapter.updatePlan(this.plan.settingsRevision, patch),
        );
        this.plan = result.plan;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'stale_version') {
          const current = (error.details as { plan?: PlanDto } | undefined)?.plan;
          if (current) this.plan = current;
          this.emit({ kind: 'plan_conflict' });
        } else {
          this.fail(error);
        }
      } finally {
        this.count('plan', -1);
        if (!this.pending.has('plan')) this.store.setState({ plan: this.plan });
      }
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

    if (changes.plan.settingsRevision > this.plan.settingsRevision) {
      this.plan = changes.plan;
      if (!this.pending.has('plan')) this.store.setState({ plan: changes.plan });
    }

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
      this.elements.set(element.id, element);
      if (this.pending.has(element.id)) continue;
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
    this.plan = payload.plan;
    this.cursor = payload.plan.revision;
    const elements = indexById(payload.elements);
    const assignments = Object.fromEntries(payload.assignments.map((a) => [a.guestId, a]));
    // Keep tombstones: undoing a deletion needs their revision.
    for (const [id, element] of this.elements) {
      if (!elements[id]) this.elements.set(id, { ...element, deleted: true });
    }
    for (const element of payload.elements) this.elements.set(element.id, element);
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
    const { elements, assignments } = this.state;
    return freeze({ elements, seats: seatsOfAssignments(assignments) }, true);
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
    this.store.setState({ elements: next.elements, assignments, failed: false });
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
      if (command.kind === 'seats') {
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

  /** Keys of what a job changes, for the pending counters: elements and guests. */
  private owned(job: Job): string[] {
    const keys = job.keys.filter((key) => key !== 'seats' && key !== CREATE);
    const guests = job.commands.flatMap((c) =>
      c.kind === 'seats' ? c.ops.map((op) => guestKey(op.guestId)) : [],
    );
    // A seat change does not own the table it waits for.
    return guests.length > 0 ? guests : keys;
  }

  private enqueue(input: Omit<Job, 'epochs'>): void {
    const slot = input.keys.join('|');
    const queued = input.merge ? this.waiting.get(slot) : undefined;
    if (
      queued &&
      queued.merge === input.merge &&
      queued.commands.every((c) => c.kind === 'update')
    ) {
      queued.commands = queued.commands.map((command) => {
        const next = input.commands.find(
          (c) => c.kind === 'update' && c.id === (command as { id: string }).id,
        );
        return command.kind === 'update' && next?.kind === 'update'
          ? { ...command, changes: { ...command.changes, ...next.changes } }
          : command;
      });
      return;
    }
    const job: Job = { ...input, epochs: input.keys.map((key) => this.epoch.get(key) ?? 0) };
    const owned = this.owned(job);
    owned.forEach((key) => this.count(key, 1));
    if (job.merge) this.waiting.set(slot, job);
    this.chain(job.keys, async () => {
      if (this.waiting.get(slot) === job) this.waiting.delete(slot);
      // Something it builds on was refused or changed by another: do not send it.
      const stale = job.keys.some((key, i) => (this.epoch.get(key) ?? 0) !== job.epochs[i]);
      try {
        if (!stale && !this.disposed) await this.perform(job);
      } catch (error) {
        this.refused(job, error);
      } finally {
        for (const command of job.commands) {
          if (command.kind === 'add') this.creating.delete(command.element.id);
        }
        const names = this.owned(job);
        names.forEach((key) => this.count(key, -1));
        for (const key of names) {
          if (this.pending.has(key)) continue;
          if (key.startsWith(GUEST)) this.showAssignment(key.slice(GUEST.length));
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
        if (!lost || this.disposed || (!retry && this.isOnline())) throw error;
        if (this.isOnline() && attempt >= 3) throw error;
        this.store.setState({ offline: true });
        await this.wait(attempt);
      }
    }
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
      for (const element of result.elements) this.elements.set(element.id, element);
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
    this.elements.set(id, result.element);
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
    this.elements.set(id, result.element);
    this.confirmAssignments(result.assignments);
  }

  private refused(job: Job, error: unknown): void {
    const elementIds = job.keys.filter((key) => key !== 'seats' && key !== CREATE);
    const guestIds = job.commands.flatMap((c) =>
      c.kind === 'seats' ? c.ops.map((op) => op.guestId) : [],
    );
    for (const key of job.keys) this.epoch.set(key, (this.epoch.get(key) ?? 0) + 1);
    if (guestIds.length > 0) this.history.drop('seats', guestIds);
    else this.history.drop('elements', elementIds);

    const api = error instanceof ApiError ? error : null;
    const details = api?.details as
      | {
          element?: ElementDto;
          elements?: ElementDto[];
          assignments?: SeatAssignmentDto[];
        }
      | undefined;
    if (api?.code === 'stale_version' || api?.code === 'seat_taken') {
      const current = details?.element ? [details.element] : (details?.elements ?? []);
      const changed = current.filter((e) => (this.elements.get(e.id)?.revision ?? -1) < e.revision);
      for (const element of changed) this.elements.set(element.id, element);
      if (details?.assignments) {
        for (const a of details.assignments) this.assignments.set(a.guestId, a);
        for (const a of details.assignments) this.showAssignment(a.guestId);
      }
      if (guestIds.length > 0) this.emit({ kind: 'seats_conflict' });
      else {
        for (const element of changed) this.emit({ kind: 'conflict', element });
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
  private async direct(run: () => Promise<void>): Promise<boolean> {
    this.count('direct', 1);
    try {
      await run();
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'stale_version') {
        this.emit({ kind: 'rules_conflict' });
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
const GUEST = 'guest:';
const guestKey = (id: string) => `${GUEST}${id}`;

const bodyOf = (element: ElementDto): CreateElementBody => {
  const { revision: _, deleted: __, ...body } = element;
  return body as CreateElementBody;
};

export type { ElementChanges, RuleBody };
