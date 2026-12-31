import { cx } from './cx';

const initial = (name: string) => Array.from(name.trim())[0]?.toLocaleUpperCase() ?? '';

const SIZES = { sm: 'size-8 text-body', md: 'size-10 text-input', lg: 'size-14 text-display-s' };

/**
 * Initials in a ring: a couple gets both with a joining word between them, a studio a square.
 * Decorative: the name is always written beside it.
 */
export function Monogram({
  names,
  connector,
  shape = 'round',
  size = 'md',
  className,
}: {
  names: readonly [string] | readonly [string, string];
  /** The word for "and" in the reader's language. */
  connector?: string;
  shape?: 'round' | 'square';
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const [first, second] = names;
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-flex shrink-0 items-center justify-center font-display leading-none select-none',
        shape === 'round'
          ? // Surface, not paper: on the dark menu it turns clear and the initials stay readable.
            'rounded-full border border-line-strong bg-surface'
          : 'rounded-m bg-accent text-text-on-ink',
        SIZES[size],
        className,
      )}
    >
      {initial(first)}
      {second !== undefined ? (
        <>
          {connector ? (
            <i className="px-px text-[0.8em] text-text-muted italic">{connector}</i>
          ) : null}
          {initial(second)}
        </>
      ) : null}
    </span>
  );
}
