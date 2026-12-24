import { cx } from './cx';

/** The brand name set in the display face; the name itself comes from config. */
export function Wordmark({
  name,
  small,
  className,
}: {
  name: string;
  small?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cx(
        'font-display tracking-[0.01em]',
        small ? 'text-body' : 'text-wordmark',
        className,
      )}
    >
      {name}
    </span>
  );
}
