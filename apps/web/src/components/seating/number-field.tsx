'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { cx } from '@/components/ui/cx';

interface Draft<T> {
  text: string;
  /** What the person was replacing when they started to type. */
  seen: T;
}

/**
 * Typed text on its way into the plan. It is applied on commit, and also when the field goes away
 * under the person's hands, so that nothing typed is dropped without an answer.
 */
export function useDraft<T>(current: T, apply: (text: string, seen: T) => void) {
  const [draft, setDraft] = useState<Draft<T> | null>(null);
  const held = useRef<Draft<T> | null>(null);
  const latest = useRef(apply);
  useEffect(() => {
    latest.current = apply;
  });
  const set = (next: Draft<T> | null) => {
    held.current = next;
    setDraft(next);
  };
  useEffect(
    () => () => {
      const pending = held.current;
      held.current = null;
      if (pending) latest.current(pending.text, pending.seen);
    },
    [],
  );
  return {
    draft,
    edit: (text: string) => set({ text, seen: held.current ? held.current.seen : current }),
    cancel: () => set(null),
    commit: () => {
      const pending = held.current;
      set(null);
      if (pending) apply(pending.text, pending.seen);
    },
  };
}

const parse = (raw: string) => (raw.trim() === '' ? NaN : Number(raw.replace(',', '.')));

/**
 * A small number with its unit, as in a drawing tool: applied on Enter or blur, stepped with
 * the arrow keys, put back on Escape.
 */
export function NumberField({
  label,
  value,
  unit,
  step = 10,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  unit: string;
  step?: number;
  min?: number;
  max?: number;
  /** `seen` is the value the new one was meant to replace. */
  onCommit: (value: number, seen: number) => void;
}) {
  const put = (parsed: number, seen: number) => {
    if (!Number.isFinite(parsed)) return;
    const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed));
    if (next !== seen) onCommit(next, seen);
  };
  // The draft lives only while the person types; otherwise the field follows the plan.
  const { draft, edit, cancel, commit } = useDraft(value, (raw, seen) => put(parse(raw), seen));
  const text = draft?.text ?? String(value);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') commit();
    else if (event.key === 'Escape') {
      cancel();
      event.stopPropagation();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const typed = parse(text);
      const from = Number.isFinite(typed) ? typed : value;
      cancel();
      put(from + (event.key === 'ArrowUp' ? step : -step), draft?.seen ?? value);
    }
  };
  return (
    <label className="flex shrink-0 items-center gap-2 text-text-muted">
      <span className="whitespace-nowrap">{label}</span>
      <span
        className={cx(
          'flex h-8 items-center gap-1 rounded-m border border-line-strong bg-surface px-2',
          'text-text focus-within:border-accent max-md:h-11 pointer-coarse:h-11',
        )}
      >
        <input
          inputMode="decimal"
          value={text}
          onChange={(event) => edit(event.target.value)}
          onBlur={commit}
          onKeyDown={onKeyDown}
          size={Math.max(2, text.length)}
          className="h-full max-w-16 bg-transparent text-right tabular-nums outline-none"
        />
        <span aria-hidden="true" className="text-text-muted">
          {unit}
        </span>
      </span>
    </label>
  );
}
