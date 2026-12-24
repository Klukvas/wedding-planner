import { cx } from './cx';

/** 3px line: accent for yes, guide colour for no. Always write the numbers next to it. */
export function Meter({
  yes,
  no = 0,
  total,
  className,
}: {
  yes: number;
  no?: number;
  total: number;
  className?: string;
}) {
  const share = (value: number) => `${total > 0 ? Math.min(100, (value / total) * 100) : 0}%`;
  return (
    <div aria-hidden="true" className={cx('flex h-0.75 bg-line', className)}>
      <div className="bg-accent" style={{ width: share(yes) }} />
      <div className="bg-guide" style={{ width: share(no) }} />
    </div>
  );
}
