'use client';

import { Check, Minus } from 'lucide-react';
import { useEffect, useRef, type InputHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';

export interface CheckboxProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'size'
> {
  /** Without visible label pass `aria-label`. The whole label row is clickable. */
  label?: ReactNode;
  hint?: ReactNode;
  /** 20px box of the guest form. */
  size?: 'md' | 'lg';
  indeterminate?: boolean;
  invalid?: boolean;
}

export function Checkbox({
  label,
  hint,
  size = 'md',
  indeterminate = false,
  invalid,
  className,
  ...props
}: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  const box = size === 'lg' ? 'size-5' : 'size-4';
  return (
    <label
      className={cx(
        'flex cursor-pointer items-start gap-3 has-disabled:cursor-not-allowed has-disabled:opacity-45',
        label ? 'py-1.5 max-md:min-h-11 max-md:py-3' : 'items-center justify-center max-md:size-11',
        className,
      )}
    >
      <span className={cx('relative flex shrink-0', box, label ? 'mt-0.5' : null)}>
        <input
          ref={ref}
          type="checkbox"
          aria-invalid={invalid || undefined}
          className={cx(
            'peer cursor-[inherit] appearance-none rounded-xs border border-control bg-surface transition-colors checked:border-accent checked:bg-accent indeterminate:border-accent indeterminate:bg-accent aria-invalid:border-danger',
            box,
          )}
          {...props}
        />
        <Check
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-auto size-3.5 scale-50 text-text-on-ink opacity-0 transition-[opacity,transform] duration-(--duration-press) ease-spring-press peer-checked:scale-100 peer-checked:opacity-100 peer-indeterminate:hidden"
        />
        <Minus
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-auto hidden size-3.5 text-text-on-ink peer-indeterminate:block"
        />
      </span>
      {label ? (
        <span className="min-w-0">
          <span className="block">{label}</span>
          {hint ? <span className="block text-caption text-text-muted">{hint}</span> : null}
        </span>
      ) : null}
    </label>
  );
}
