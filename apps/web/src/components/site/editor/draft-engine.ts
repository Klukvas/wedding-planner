/**
 * The autosaved draft behind the editor, free of React.
 *
 * `server` is the last state read from the server and `local` what the person has made of it; what
 * is still to be saved is the difference. Every own edit comes with the state it was made on, and
 * every newer server state is merged against the state the own edits started from. An edit is
 * therefore saved, merged or refused with a notice, and "saved" means the server holds it all.
 */
import type { SiteEditorDto } from '@wp/core/contracts/site';
import {
  applyPatch,
  applyToState,
  diff,
  rebaseState,
  stateOf,
  type Area,
  type DraftState,
  type Patch,
  type Rebased,
} from './merge';

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

export interface DraftPorts {
  send: (version: number, patch: Patch) => Promise<SiteEditorDto>;
  load: () => Promise<SiteEditorDto>;
  /** True when the refusal means somebody else changed the site, so reading it again helps. */
  isOutdated: (error: unknown) => boolean;
  /** True when the server will not take what was sent, however often it is asked. */
  isRefused: (error: unknown) => boolean;
}

export interface DraftSnapshot {
  view: SiteEditorDto;
  /** What `view` shows: hand it back with an edit made on it. */
  state: DraftState;
  status: SaveStatus;
  error: unknown;
  /** Attempts that failed in a row for a reason that may pass; 0 when there is nothing to retry. */
  failures: number;
  /** Set once a partner's change had to be merged in. */
  merged: boolean;
  /** Where both had changed the same thing and the editor's own version was kept. */
  conflicts: readonly Area[];
  /** Where an own change could not be kept. */
  dropped: readonly Area[];
}

const ATTEMPTS = 4;
type Key = keyof Patch;
const keysOf = (patch: Patch) => Object.keys(patch) as Key[];

export function createDraft(initial: SiteEditorDto, ports: DraftPorts) {
  let server = initial;
  let local = stateOf(initial);
  /** A request whose reply never came: the server may or may not hold it. */
  let unconfirmed: { base: DraftState; patch: Patch } | null = null;
  /** Parts the server refused. They wait, so the rest keeps saving, until they are edited again. */
  const held = new Map<Key, unknown>();
  /** Counts own edits, and remembers the last one of each part. */
  let edits = 0;
  const editedAt = new Map<Key, number>();
  let saving = false;
  let failure: unknown = null;
  let failures = 0;
  let merged = false;
  let conflicts: readonly Area[] = [];
  let dropped: readonly Area[] = [];
  /** How many states of a partner have been taken in, and how many each shown state knew of. */
  let partner = 0;
  const knew = new WeakMap<DraftState, number>();
  let running: Promise<unknown> | null = null;
  let snapshot: DraftSnapshot;
  const listeners = new Set<() => void>();

  const unsent = (): Patch => {
    const patch = diff(stateOf(server), local);
    for (const key of held.keys()) delete patch[key];
    return patch;
  };

  const status = (): SaveStatus => {
    if (saving) return 'saving';
    if (failure) return 'error';
    if (unconfirmed || keysOf(unsent()).length) return 'dirty';
    return held.size ? 'error' : 'saved';
  };

  const publish = () => {
    const differs = diff(stateOf(server), local);
    for (const key of held.keys()) if (differs[key] === undefined) held.delete(key);
    knew.set(local, partner);
    const { slots: _slots, ...fields } = local;
    snapshot = {
      view: applyPatch(server, { ...fields, slots: differs.slots } as Patch),
      state: local,
      status: status(),
      error: failure ?? held.values().next().value ?? null,
      failures: failure ? failures : 0,
      merged,
      conflicts,
      dropped,
    };
    for (const listener of listeners) listener();
  };
  publish();

  const report = (found: Rebased) => {
    if (found.conflicts.length) conflicts = [...new Set([...conflicts, ...found.conflicts])];
    if (found.dropped.length) dropped = [...new Set([...dropped, ...found.dropped])];
    if (found.conflicts.length || found.dropped.length) merged = true;
  };

  /**
   * Takes a newer server state in. `base` is what the own edits since then started from: the last
   * state read, or what was just sent. `own` is how far our own request moved the version.
   */
  const adopt = (next: SiteEditorDto, base: DraftState, own: number) => {
    const theirs = stateOf(next);
    const rebased = rebaseState(base, theirs, diff(base, local));
    local = applyToState(theirs, rebased.patch);
    if (next.version > server.version + own) {
      partner += 1;
      merged = true;
    }
    server = next;
    report(rebased);
    publish();
  };

  /** Reads the site again; true when it had changed. */
  const pull = async () => {
    const next = await ports.load();
    const changed = next.version !== server.version;
    adopt(next, stateOf(server), 0);
    return changed;
  };

  /** Finds out what became of a request that got no reply. */
  const confirm = async () => {
    const next = await ports.load();
    const { base, patch } = unconfirmed!;
    unconfirmed = null;
    if (next.version === server.version) return;
    const sent = applyToState(base, patch);
    const found = rebaseState(base, stateOf(next), patch);
    if (!keysOf(found.patch).length && !found.dropped.length) return adopt(next, sent, 1);
    // Not all of it is there: either it never arrived, or a partner has written since.
    const later = diff(sent, local);
    adopt(next, base, 0);
    // Had it arrived, what was typed since was typed over it, a value taken back included.
    const again = rebaseState(sent, local, later);
    local = applyToState(local, again.patch);
    report(again);
    publish();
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

  /** Sends what is unsent: once, or key by key after a refusal, to find the part refused. */
  async function deliver(): Promise<void> {
    let apart = false;
    const tried = new Set<Key>();
    let outdated = 0;
    for (;;) {
      const all = unsent();
      const keys = keysOf(all).filter((key) => !tried.has(key));
      const [first] = keys;
      if (!first) return;
      const patch = apart ? ({ [first]: all[first] } as Patch) : all;
      const base = stateOf(server);
      const { version } = server;
      const before = edits;
      try {
        const next = await ports.send(version, patch);
        adopt(next, applyToState(base, patch), 1);
        if (!apart) return;
        tried.add(first);
        outdated = 0;
      } catch (error) {
        let refused = ports.isRefused(error);
        if (ports.isOutdated(error)) {
          outdated += 1;
          const changed = await pull();
          if (changed && outdated < ATTEMPTS) continue;
          if (changed) throw error;
          // Nobody else wrote, so asking again gets the same answer.
          refused = true;
        }
        if (!refused) {
          unconfirmed = { base, patch };
          throw error;
        }
        if (!apart && keys.length > 1) apart = true;
        // Only what was sent is refused, not what has been typed over it since.
        else if ((editedAt.get(first) ?? 0) <= before) held.set(first, error);
      }
    }
  }

  async function save(): Promise<void> {
    if (!unconfirmed && !keysOf(unsent()).length) {
      if (failure) {
        failure = null;
        publish();
      }
      return;
    }
    const known = partner;
    saving = true;
    failure = null;
    publish();
    try {
      if (unconfirmed) await confirm();
      await deliver();
      failures = 0;
      // The plain notice has been there for a whole quiet save; the others wait to be read.
      if (partner === known && !conflicts.length && !dropped.length) merged = false;
    } catch (error) {
      failure = error;
      failures += 1;
      throw error;
    } finally {
      saving = false;
      publish();
    }
  }

  /**
   * Sends at once when nothing else is running, so it also serves a page that is going away.
   * Rejects also when a part is being held back, so nobody moves on as if it were saved.
   */
  const flush = () =>
    exclusive(async () => {
      await save();
      if (held.size) throw held.values().next().value;
    });

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => snapshot,
    /** `seen` is the state the edit was made on, when that was not necessarily the latest. */
    change(patch: Patch, seen: DraftState = local) {
      if (seen === local) local = applyToState(local, patch);
      else {
        // A screen that only lagged behind one's own typing has no partner to clash with.
        const own = knew.get(seen) === partner;
        const rebased = rebaseState(seen, local, patch, own);
        if (!own) report(rebased);
        local = applyToState(local, rebased.patch);
      }
      edits += 1;
      for (const key of keysOf(patch)) {
        editedAt.set(key, edits);
        held.delete(key);
      }
      failure = null;
      publish();
    },
    flush,
    /** Tries again, the refused parts included. */
    retry() {
      held.clear();
      publish();
      return flush();
    },
    /** Shows what a partner has saved, without waiting for an own save to run into it. */
    refresh: () => exclusive(async () => void (unconfirmed ? await confirm() : await pull())),
    dismiss() {
      merged = false;
      conflicts = [];
      dropped = [];
      publish();
    },
    /** For requests that change the site themselves (uploads, publishing). */
    async run(request: () => Promise<SiteEditorDto>) {
      await exclusive(save);
      await exclusive(async () => {
        const next = await request();
        adopt(next, stateOf(server), 1);
      });
    },
  };
}
