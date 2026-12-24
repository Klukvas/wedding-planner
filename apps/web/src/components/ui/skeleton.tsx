import { cx } from './cx';

/** A placeholder of the same size as what is coming; give it the size through `className`. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cx('block rounded-s bg-surface-sunken motion-safe:animate-pulse', className)}
    />
  );
}
