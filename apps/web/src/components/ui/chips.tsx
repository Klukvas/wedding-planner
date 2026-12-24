import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cx } from './cx';

/** Chips filter the list in view (tabs switch scope). */
export function Chip({
  active = false,
  count,
  children,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  active?: boolean;
  count?: number;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cx(
        'inline-flex h-9 shrink-0 items-center gap-2 rounded-pill border px-3 text-small whitespace-nowrap transition-[background-color,color,transform] duration-(--duration-press) ease-spring-press motion-safe:active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 max-md:h-11',
        active
          ? 'border-text bg-text text-text-on-ink'
          : 'border-line-strong text-text hover:bg-surface-sunken',
        className,
      )}
      {...props}
    >
      {children}
      {count === undefined ? null : (
        <span className={cx('tabular-nums', active ? 'text-line' : 'text-text-muted')}>
          {count}
        </span>
      )}
    </button>
  );
}

export function ChipGroup({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cx('flex flex-wrap gap-2', className)}>
      {children}
    </div>
  );
}
