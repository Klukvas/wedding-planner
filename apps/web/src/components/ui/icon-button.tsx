import type { LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes, Ref } from 'react';
import { cx } from './cx';
import { Spinner } from './spinner';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: LucideIcon;
  /** The accessible name; an icon alone says nothing to a screen reader. */
  label: string;
  size?: 'sm' | 'md';
  /** Pressed look of a toolbar tool. */
  active?: boolean;
  loading?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({
  icon: Icon,
  label,
  size = 'md',
  active,
  loading,
  className,
  type = 'button',
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      aria-pressed={active}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-m text-text-secondary transition-[background-color,transform] duration-(--duration-press) ease-spring-press hover:bg-surface-sunken motion-safe:active:scale-95',
        'disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent',
        size === 'sm' ? 'size-8 max-md:size-11' : 'size-9 max-md:size-11',
        active && 'bg-surface-sunken text-text',
        className,
      )}
      {...props}
    >
      {loading ? <Spinner /> : <Icon size={18} aria-hidden="true" />}
    </button>
  );
}
