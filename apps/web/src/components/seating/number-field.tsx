'use client';

import { useState, type KeyboardEvent } from 'react';
import { cx } from '@/components/ui/cx';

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
  onCommit: (value: number) => void;
}) {
  // The draft lives only while the person types; otherwise the field follows the plan.
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(value);
  const commit = (raw: string) => {
    setDraft(null);
    const parsed = Number(raw.replace(',', '.'));
    if (!Number.isFinite(parsed) || raw.trim() === '') return;
    const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed));
    if (next !== value) onCommit(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') commit(text);
    else if (event.key === 'Escape') {
      setDraft(null);
      event.stopPropagation();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      commit(String(value + (event.key === 'ArrowUp' ? step : -step)));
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
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => draft !== null && commit(draft)}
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
