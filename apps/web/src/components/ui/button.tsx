import type { LucideIcon } from 'lucide-react';
import Link from 'next/link';
import type { ButtonHTMLAttributes, ComponentProps, MouseEvent, ReactNode, Ref } from 'react';
import { cx } from './cx';
import { Spinner } from './spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'destructive' | 'danger';
/** xs is for desktop inline actions, guest is the main action of guest pages. */
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'guest';

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'border-transparent bg-action text-text-on-ink hover:bg-action-hover active:bg-action-active disabled:hover:bg-action',
  secondary:
    'border-line-strong bg-surface text-text hover:bg-surface-sunken disabled:hover:bg-surface',
  quiet:
    'border-transparent text-text-secondary hover:bg-surface-sunken disabled:hover:bg-transparent',
  destructive:
    // Outlined in red at rest: told from burgundy actions by hue and words, filled only in a confirmation.
    'border-danger/45 bg-surface text-danger hover:bg-danger-soft disabled:hover:bg-surface',
  // Only inside a confirmation dialog.
  danger: 'border-transparent bg-danger text-text-on-ink hover:bg-danger-hover',
};

// Under 900px every size gets a 44px hit height.
const SIZES: Record<ButtonSize, string> = {
  xs: 'h-7 px-2 text-caption max-md:h-11',
  sm: 'h-8 px-3 text-small max-md:h-11',
  md: 'h-10 px-4 text-body max-md:h-11',
  lg: 'h-12 px-6 text-body-touch',
  guest: 'h-13 px-6 text-body-touch',
};

interface Look {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Full width of the container. */
  block?: boolean;
}

export function buttonClass({ variant = 'secondary', size = 'md', block }: Look = {}): string {
  return cx(
    'relative inline-flex shrink-0 items-center justify-center gap-2 rounded-m border font-medium whitespace-nowrap select-none',
    'transition-[background-color,transform,opacity] duration-(--duration-press) ease-spring-press motion-safe:active:scale-[0.98]',
    'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
    'aria-busy:cursor-progress aria-busy:active:scale-100',
    VARIANTS[variant],
    SIZES[size],
    block && 'w-full',
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, Look {
  loading?: boolean;
  icon?: LucideIcon;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant,
  size,
  block,
  loading = false,
  icon: Icon,
  children,
  className,
  type = 'button',
  onClick,
  ...props
}: ButtonProps) {
  // The ring takes the icon's place; with neither icon nor spare width it covers the label,
  // so the button never changes size while loading.
  const overlay = loading && !Icon && !block;
  return (
    <button
      type={type}
      className={cx(buttonClass({ variant, size, block }), className)}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      // Not the disabled attribute: a loading button keeps the focus it had.
      onClick={loading ? (event: MouseEvent) => event.preventDefault() : onClick}
      {...props}
    >
      {loading && !overlay ? <Spinner /> : Icon ? <Icon size={16} aria-hidden="true" /> : null}
      <span className={cx(overlay && 'opacity-0')}>{children}</span>
      {overlay ? <Spinner className="absolute inset-0 m-auto" /> : null}
    </button>
  );
}

export function ButtonLink({
  variant,
  size,
  block,
  icon: Icon,
  children,
  className,
  ...props
}: ComponentProps<typeof Link> & Look & { icon?: LucideIcon }) {
  return (
    <Link className={cx(buttonClass({ variant, size, block }), className)} {...props}>
      {Icon ? <Icon size={16} aria-hidden="true" /> : null}
      <span>{children}</span>
    </Link>
  );
}

/** Text link in the link colour (the accent outside the public pages), 44px high on touch. */
export function TextLink({ className, ...props }: ComponentProps<typeof Link>) {
  return (
    <Link
      className={cx(
        'inline-flex items-center rounded-xs text-small text-link underline decoration-link/40 underline-offset-3 hover:decoration-link max-md:min-h-11',
        className,
      )}
      {...props}
    />
  );
}
