import { cx } from './cx';

/** 16px ring used by loading states; the surrounding element says what is loading. */
export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-block size-4 shrink-0 animate-[spin_700ms_linear_infinite] rounded-full border-[1.5px] border-current border-r-transparent',
        className,
      )}
    />
  );
}
