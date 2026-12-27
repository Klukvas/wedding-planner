/**
 * What keeps the edits of an open floor plan from being lost: the page is not sent away to sign
 * in while they wait, and what is unsent is kept in the browser and made again on the next open.
 */
import { holdSignIn } from '../query/live';
import type { FloorEngine } from './engine';
import {
  browserLocks,
  browserStorage,
  FloorJournal,
  type JournalLocks,
  type JournalStorage,
} from './journal';

/** How long to wait before reading the plan again when it could not be read. */
const RELOAD_RETRY_MS = 3000;

/**
 * Holds sign-in while anything is unsent, and while the editor is open and cannot reach the
 * server. The returned function is for leaving the editor: what is unsent is still sent after.
 * `isKept` tells that the unsent edits are kept in the browser too; once the editor is left that
 * is enough, and other pages may send the tab to sign in, so a 401 retried for ever cannot hold
 * them back.
 */
export function holdSignInWhileUnsaved(
  engine: FloorEngine,
  isKept: () => boolean = () => false,
): () => void {
  let open = true;
  let release: (() => void) | null = null;
  const update = () => {
    const { pending, link } = engine.state;
    const needed = open ? pending > 0 || link !== 'ok' : pending > 0 && !isKept();
    if (needed) release ??= holdSignIn();
    else {
      release?.();
      release = null;
    }
    if (!open && pending === 0) stop();
  };
  const stop = engine.store.subscribe(update);
  update();
  return () => {
    open = false;
    update();
  };
}

/**
 * Keeps the journal in step with what is unsent. After the returned function ran it goes on
 * until everything has been sent.
 */
export function recordUnsent(engine: FloorEngine, journal: FloorJournal): () => void {
  let open = true;
  const record = () => {
    journal.write(engine.queued());
    if (!open && journal.empty) stop();
  };
  const stop = engine.subscribeQueue(record);
  record();
  return () => {
    open = false;
    journal.close();
    if (journal.empty) stop();
  };
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Makes again what closed tabs did not get to send; how many actions were applied. That is
 * checked against a fresh read of the plan, never against the page as it was rendered.
 */
export async function restoreUnsent(
  engine: FloorEngine,
  journal: FloorJournal,
  {
    signal,
    retryIn = () => pause(RELOAD_RETRY_MS, signal),
  }: { signal: AbortSignal; retryIn?: () => Promise<void> },
): Promise<number> {
  const writable = () => !signal.aborted && engine.state.canWrite;
  // Most openings: the plan came with the page, and reading it again would only slow that down.
  if (!writable() || !journal.hasOthers) return 0;
  while (!(await engine.reload())) {
    if (!writable()) return 0;
    await retryIn();
    if (!writable()) return 0;
  }
  if (!writable()) return 0;
  // Once taken, the entries are gone from the browser: from here on nothing may stop.
  const actions = await journal.collect();
  return actions.length > 0 ? engine.resume(actions) : 0;
}

export interface KeepOptions {
  userId: string;
  onRestored: (count: number) => void;
  storage?: JournalStorage | null;
  locks?: JournalLocks | null;
}

/** For the editor page; the returned function is for leaving it. */
export function keepUnsent(
  engine: FloorEngine,
  { userId, onRestored, storage = browserStorage(), locks = browserLocks() }: KeepOptions,
): () => void {
  if (!storage) return holdSignInWhileUnsaved(engine);
  const journal = new FloorJournal({ userId, planId: engine.state.plan.id, storage, locks });
  const leave = recordUnsent(engine, journal);
  const release = holdSignInWhileUnsaved(engine, () => !journal.empty);
  const controller = new AbortController();
  restoreUnsent(engine, journal, { signal: controller.signal }).then(
    (count) => count > 0 && onRestored(count),
    (error: unknown) => console.error('floor journal: restoring failed', error),
  );
  return () => {
    controller.abort();
    leave();
    release();
  };
}
