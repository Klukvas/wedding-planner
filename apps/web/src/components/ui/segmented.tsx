'use client';

import { Check } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cx } from './cx';

export interface SegmentedProps<V extends string> {
  /** Accessible name of the group, e.g. the guest whose answer this is. */
  label: string;
  options: readonly { value: V; label: ReactNode }[];
  /** Null means neither side is selected. */
  value: V | null;
  onValueChange: (value: V) => void;
  /** `answer` is the large RSVP control: the chosen side is ink with a check. */
  appearance?: 'switch' | 'answer';
  block?: boolean;
  disabled?: boolean;
  name?: string;
  className?: string;
}

export function Segmented<V extends string>(props: SegmentedProps<V>) {
  const { label, options, value, onValueChange, appearance = 'switch', block, disabled } = props;
  const generated = useId();
  const answer = appearance === 'answer';
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx(
        'gap-0.5 rounded-l bg-surface-sunken p-0.5',
        block ? 'flex' : 'inline-flex',
        disabled && 'opacity-45',
        props.className,
      )}
    >
      {options.map((option) => (
        <label
          key={option.value}
          className={cx(
            'relative inline-flex items-center justify-center gap-1.5 rounded-m whitespace-nowrap text-text-secondary transition-[background-color,color,transform] duration-(--duration-press) ease-spring-press',
            'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus',
            disabled ? 'cursor-not-allowed' : 'cursor-pointer motion-safe:active:scale-[0.97]',
            block && 'flex-1',
            answer
              ? 'min-h-11 min-w-21 px-3 text-body-touch has-checked:bg-action has-checked:text-text-on-ink'
              : 'min-h-7 px-3 text-small has-checked:bg-surface has-checked:text-text has-checked:shadow-[0_0_0_1px_var(--color-line-strong)] max-md:min-h-11 pointer-coarse:min-h-11',
          )}
        >
          <input
            type="radio"
            name={props.name ?? generated}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onValueChange(option.value)}
            className="sr-only"
          />
          {answer && value === option.value ? <Check size={16} aria-hidden="true" /> : null}
          {option.label}
        </label>
      ))}
    </div>
  );
}
