'use client';

import { useId, type ReactNode } from 'react';
import { cx } from './cx';
import { FieldError } from './field';

export interface RadioOption<V extends string> {
  value: V;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps<V extends string> {
  legend: ReactNode;
  options: readonly RadioOption<V>[];
  value: V | null;
  onValueChange: (value: V) => void;
  name?: string;
  error?: ReactNode;
  /** `cards` draws each choice as a bordered block, two in a row where they fit. */
  appearance?: 'list' | 'cards';
  className?: string;
}

export function RadioGroup<V extends string>(props: RadioGroupProps<V>) {
  const { legend, options, value, onValueChange, error, appearance = 'list', className } = props;
  const generated = useId();
  const name = props.name ?? generated;
  const cards = appearance === 'cards';
  return (
    <fieldset className={cx('min-w-0', className)} aria-describedby={error ? generated : undefined}>
      <legend className="mb-1.5 text-small text-text-secondary">{legend}</legend>
      <div className={cx('grid', cards ? 'gap-2 min-[22rem]:grid-cols-2' : 'gap-0.5')}>
        {options.map((option) => (
          <label
            key={option.value}
            className={cx(
              'flex cursor-pointer items-start gap-3 has-disabled:cursor-not-allowed has-disabled:opacity-45',
              cards
                ? 'rounded-l border border-control bg-surface p-3 transition-colors hover:border-text-secondary has-checked:border-accent has-checked:bg-accent-soft has-checked:shadow-[inset_0_0_0_1px_var(--color-accent)]'
                : 'py-1.5 max-md:min-h-11 max-md:py-3',
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={option.disabled}
              onChange={() => onValueChange(option.value)}
              className="mt-0.5 size-4 shrink-0 cursor-[inherit] appearance-none rounded-full border border-control bg-surface checked:border-5 checked:border-accent"
            />
            <span className="min-w-0">
              <span className={cx('block', cards && 'font-medium')}>{option.label}</span>
              {option.hint ? (
                <span className="block text-caption text-text-muted">{option.hint}</span>
              ) : null}
            </span>
          </label>
        ))}
      </div>
      {error ? <FieldError id={generated}>{error}</FieldError> : null}
    </fieldset>
  );
}
