/**
 * The autosaved draft behind the editor, free of React. One invariant: `pending` is always an
 * edit of what `server` plus the request in flight hold, so it is rebased whenever either changes.
 */
import type { SiteEditorDto } from '@wp/core/contracts/site';
import {
  applyPatch,
  applyToState,
  combine,
  rebaseState,
  stateOf,
  type Area,
  type Patch,
} from './merge';

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

export interface DraftPorts {
  send: (version: number, patch: Patch) => Promise<SiteEditorDto>;
  load: () => Promise<SiteEditorDto>;
  /** True when the refusal means somebody else changed the site, so reading it again helps. */
  isOutdated: (error: unknown) => boolean;
}

export interface DraftSnapshot {
  view: SiteEditorDto;
  status: SaveStatus;
  error: unknown;
  /** Set once a partner's change had to be merged in. */
  merged: boolean;
  /** Where both had changed the same thing and the editor's own version was kept. */
  conflicts: readonly Area[];
}

const ATTEMPTS = 4;
const isEmpty = (patch: Patch) => Object.keys(patch).length === 0;

export function createDraft(initial: SiteEditorDto, ports: DraftPorts) {
  let server = initial;
  let flight: Patch = {};
  let pending: Patch = {};
  let status: SaveStatus = 'saved';
  let error: unknown = null;
  let merged = false;
  let conflicts: readonly Area[] = [];
  let running: Promise<unknown> | null = null;
  let snapshot: DraftSnapshot;
  const listeners = new Set<() => void>();

  const publish = () => {
    snapshot = {
      view: applyPatch(server, combine(flight, pending)),
      status,
      error,
      merged,
      conflicts,
    };
    for (const listener of listeners) listener();
  };
  publish();

  const report = (found: readonly Area[]) => {
    if (found.length) conflicts = [...new Set([...conflicts, ...found])];
  };

  /** Takes a newer server state, moving the request in flight and the later edits onto it. */
  const adopt = (next: SiteEditorDto) => {
    const was = stateOf(server);
    const now = stateOf(next);
    const sent = rebaseState(was, now, flight);
    const later = rebaseState(applyToState(was, flight), applyToState(now, sent.patch), pending);
    report([...sent.conflicts, ...later.conflicts]);
    server = next;
    flight = sent.patch;
    pending = later.patch;
  };

  /** One request that changes the site at a time. */
  async function exclusive<T>(job: () => Promise<T>): Promise<T> {
    while (running) await running.catch(() => undefined);
    const run = job();
    running = run;
    try {
      return await run;
    } finally {
      running = null;
    }
  }

  async function save(): Promise<void> {
    if (isEmpty(pending)) return;
    flight = pending;
    pending = {};
    status = 'saving';
    publish();
    try {
      for (let attempt = 1; !isEmpty(flight); attempt += 1) {
        try {
          const next = await ports.send(server.version, flight);
          // What the server now holds includes the request; only later edits are left.
          pending = rebaseState(
            applyToState(stateOf(server), flight),
            stateOf(next),
            pending,
          ).patch;
          server = next;
          flight = {};
        } catch (failure) {
          if (attempt >= ATTEMPTS || !ports.isOutdated(failure)) throw failure;
          merged = true;
          adopt(await ports.load());
        }
      }
      error = null;
      status = isEmpty(pending) ? 'saved' : 'dirty';
      publish();
    } catch (failure) {
      pending = combine(flight, pending);
      flight = {};
      error = failure;
      status = 'error';
      publish();
      throw failure;
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => snapshot,
    change(patch: Patch) {
      pending = combine(pending, patch);
      status = 'dirty';
      publish();
    },
    flush: () => exclusive(save),
    /** For requests that change the site themselves (uploads, publishing). */
    async run(request: () => Promise<SiteEditorDto>) {
      await exclusive(save);
      await exclusive(async () => {
        const next = await request();
        adopt(next);
        if (isEmpty(pending)) status = 'saved';
        publish();
      });
    },
  };
}
