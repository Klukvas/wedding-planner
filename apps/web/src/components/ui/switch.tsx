import type { InputHTMLAttributes, ReactNode } from 'react';
import { cx } from './cx';

export interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role'> {
  label: ReactNode;
  hint?: ReactNode;
}

/** For settings that apply at once; a choice that waits for "save" is a checkbox. */
export function Switch({ label, hint, className, ...props }: SwitchProps) {
  return (
    <label
      className={cx(
        'flex min-h-11 cursor-pointer items-center justify-between gap-4 has-disabled:cursor-not-allowed has-disabled:opacity-45',
        className,
      )}
    >
      <span className="min-w-0">
        <span className="block">{label}</span>
        {hint ? <span className="block text-caption text-text-muted">{hint}</span> : null}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="relative h-6 w-10 shrink-0 cursor-[inherit] appearance-none rounded-full border border-control bg-surface-sunken transition-colors before:absolute before:top-0.75 before:left-0.75 before:size-4 before:rounded-full before:bg-text-muted before:transition-[translate,background-color] before:duration-(--duration-press) before:ease-spring-press checked:border-accent checked:bg-accent checked:before:translate-x-4 checked:before:bg-text-on-ink"
        {...props}
      />
    </label>
  );
}
