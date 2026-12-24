/**
 * Inverses of element operations. Redo is the inverse of the applied undo. The revision in the
 * result is the one the editor received for its own change, so an element touched by somebody
 * else since then answers 409 and the entry is dropped.
 */
export interface HistoryElement {
  id: string;
  revision: number;
}

export type AppliedElementChange<E extends HistoryElement> =
  | { kind: 'create' | 'restore' | 'delete'; element: E }
  | { kind: 'update'; before: E; after: E; keys: readonly (keyof E)[] };

export type ElementCommand<E extends HistoryElement> =
  | { kind: 'delete' | 'restore'; elementId: string; revision: number }
  | { kind: 'update'; elementId: string; revision: number; changes: Partial<E> };

export function invertElementChange<E extends HistoryElement>(
  change: AppliedElementChange<E>,
): ElementCommand<E> {
  if (change.kind === 'update') {
    const changes: Partial<E> = {};
    for (const key of change.keys) changes[key] = change.before[key];
    return { kind: 'update', elementId: change.after.id, revision: change.after.revision, changes };
  }
  return {
    kind: change.kind === 'delete' ? 'restore' : 'delete',
    elementId: change.element.id,
    revision: change.element.revision,
  };
}
