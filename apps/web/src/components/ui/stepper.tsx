'use client';

import { Minus, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { KeyboardEvent } from 'react';
import { cx } from './cx';

export interface StepperProps {
  /** Accessible name, e.g. "Seats". */
  label: string;
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  className?: string;
}

export function Stepper(props: StepperProps) {
  const { label, value, onValueChange, min = 0, max = 999, step = 1, disabled } = props;
  const t = useTranslations('common');
  const set = (next: number) => onValueChange(Math.min(max, Math.max(min, next)));
  const onKeyDown = (event: KeyboardEvent) => {
    const next = { ArrowUp: value + step, ArrowDown: value - step, Home: min, End: max }[event.key];
    if (next === undefined || disabled) return;
    event.preventDefault();
    set(next);
  };
  const button =
    'flex w-8 items-center justify-center rounded-s hover:bg-surface-sunken disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent max-md:w-11 pointer-coarse:w-11';
  return (
    <div
      className={cx(
        'inline-flex h-8 items-stretch rounded-m border border-line-strong bg-surface max-md:h-11.5 pointer-coarse:h-11.5',
        disabled && 'opacity-45',
        props.className,
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('decrease')}
        disabled={disabled || value <= min}
        onClick={() => set(value - step)}
        className={button}
      >
        <Minus size={16} aria-hidden="true" />
      </button>
      <span
        role="spinbutton"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-disabled={disabled || undefined}
        onKeyDown={onKeyDown}
        className="flex min-w-8 items-center justify-center rounded-s px-1 font-medium tabular-nums"
      >
        {value}
      </span>
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('increase')}
        disabled={disabled || value >= max}
        onClick={() => set(value + step)}
        className={button}
      >
        <Plus size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
