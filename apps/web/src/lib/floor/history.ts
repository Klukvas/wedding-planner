/** Undo and redo as immer patches. An entry somebody else has touched since is thrown away. */
import { LIMITS } from '@wp/config/limits';
import type { Patch } from 'immer';

export interface Entry {
  forward: Patch[];
  backward: Patch[];
  /** Successive changes with the same key within a moment become one step. */
  merge?: string;
  at: number;
}

const MERGE_WINDOW_MS = 900;

type Section = 'elements' | 'seats' | 'hall';

const touches = (patch: Patch, section: Section, ids: ReadonlySet<string>) =>
  patch.path[0] === section && ids.has(String(patch.path[1]));

export class History {
  private undoStack: Entry[] = [];
  private redoStack: Entry[] = [];

  constructor(private readonly limit: number = LIMITS.undoSteps) {}

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get size(): number {
    return this.undoStack.length;
  }

  push(entry: Entry): void {
    this.redoStack = [];
    const last = this.undoStack.at(-1);
    if (entry.merge && last?.merge === entry.merge && entry.at - last.at < MERGE_WINDOW_MS) {
      this.undoStack[this.undoStack.length - 1] = {
        forward: [...last.forward, ...entry.forward],
        backward: [...entry.backward, ...last.backward],
        merge: entry.merge,
        at: entry.at,
      };
      return;
    }
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
  }

  /** The patches to apply; the entry moves to the other stack. */
  undo(): Patch[] | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.redoStack.push({ ...entry, merge: undefined });
    return entry.backward;
  }

  redo(): Patch[] | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push(entry);
    return entry.forward;
  }

  drop(section: Section, ids: readonly string[]): void {
    const set = new Set(ids);
    const clean = (entry: Entry) =>
      !entry.forward.some((p) => touches(p, section, set)) &&
      !entry.backward.some((p) => touches(p, section, set));
    this.undoStack = this.undoStack.filter(clean);
    this.redoStack = this.redoStack.filter(clean);
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
