/**
 * Undo and redo. One entry is one action and undo replays exactly its writes; what somebody else
 * has touched since, or what was never applied, is no longer part of it.
 */
import { LIMITS } from '@wp/config/limits';
import { composite, keyOf, sameAs, type Change, type Write } from './doc';

export interface Entry {
  intent: number;
  writes: Write[];
  /** Successive actions with the same key within a moment become one step. */
  merge?: string;
  at: number;
}

const MERGE_WINDOW_MS = 900;

/** What an undo or redo still has to do, and how many of the step's writes are lost to it. */
export interface Replay {
  changes: { change: Change; of: Write[] }[];
  taken: number;
}

const alive = (write: Write) => !write.refused && !write.stale;
/** A step with nothing applied was never there. One a co-editor has taken still answers. */
const living = (entry: Entry) => entry.writes.some((write) => !write.refused);

export class History {
  private undoStack: Entry[] = [];
  private redoStack: Entry[] = [];

  constructor(private readonly limit: number = LIMITS.undoSteps) {}

  get canUndo(): boolean {
    return this.undoStack.some(living);
  }

  get canRedo(): boolean {
    return this.redoStack.some(living);
  }

  push(entry: Entry): void {
    this.redoStack = [];
    this.undoStack = this.undoStack.filter(living);
    const last = this.undoStack.at(-1);
    const untouched = !last?.writes.some((write) => write.stale);
    if (
      untouched &&
      entry.merge &&
      last?.merge === entry.merge &&
      entry.at - last.at < MERGE_WINDOW_MS
    ) {
      // Not across somebody else's value: undo would take theirs away with ours.
      const follows = entry.writes.every((write) => {
        const previous = last.writes.filter((w) => alive(w) && keyOf(w) === keyOf(write)).at(-1);
        return !previous || sameAs(write, previous.after, write.before);
      });
      if (follows) {
        this.undoStack[this.undoStack.length - 1] = {
          ...last,
          writes: [...last.writes, ...entry.writes],
          at: entry.at,
        };
        return;
      }
    }
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
  }

  /**
   * The changes that take the last step back, or the given action wherever it is. Null when there
   * is no such step.
   */
  undo(intent?: number): Replay | null {
    this.undoStack = this.undoStack.filter(living);
    const index =
      intent === undefined
        ? this.undoStack.length - 1
        : this.undoStack.findIndex((entry) => entry.writes.some((w) => w.intent === intent));
    const [entry] = index < 0 ? [] : this.undoStack.splice(index, 1);
    if (!entry) return null;
    if (entry.writes.some(alive)) this.redoStack.push({ ...entry, merge: undefined });
    return replayOf(entry, reversed, true);
  }

  redo(): Replay | null {
    this.redoStack = this.redoStack.filter(living);
    const entry = this.redoStack.pop();
    if (!entry) return null;
    if (entry.writes.some(alive)) this.undoStack.push(entry);
    return replayOf(entry, (write) => write);
  }

  /** True when the action was already taken back and can be redone. */
  undone(intent: number): boolean {
    return this.redoStack.some((entry) => entry.writes.some((w) => w.intent === intent));
  }

  /** Somebody else has changed these: nothing of ours on them is undone any more. */
  forget(touches: (write: Write) => boolean): void {
    for (const entry of [...this.undoStack, ...this.redoStack]) {
      // Seats of one action stand or fall together, or a swap would seat two on one chair.
      const seats = entry.writes.some((w) => w.kind === 'seat' && touches(w));
      for (const write of entry.writes) {
        if (touches(write) || (seats && write.kind === 'seat')) write.stale = true;
      }
    }
  }

  each(visit: (write: Write) => void): void {
    for (const entry of [...this.undoStack, ...this.redoStack]) entry.writes.forEach(visit);
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

const reversed = (change: Change) =>
  ({ ...change, before: change.after, after: change.before }) as Change;

function replayOf(entry: Entry, turn: (write: Change) => Change, backwards = false): Replay {
  const writes = composite(entry.writes.filter(alive));
  if (backwards) writes.reverse();
  return {
    changes: writes.map(({ write, all }) => ({ change: turn(bare(write)), of: all })),
    taken: entry.writes.filter((write) => write.stale && !write.refused).length,
  };
}

export function bare({
  intent: _,
  refused: __,
  stale: ___,
  replay: ____,
  ...change
}: Write): Change {
  return change as Change;
}
