import { cx } from '../ui/cx';
import { oliveBranch, type BranchShape } from './olive';

/** Server-rendered ornament in `currentColor`. The markup is generated here, never from data. */
export function OliveBranch({ className, ...shape }: BranchShape & { className?: string }) {
  return (
    <svg
      viewBox={`0 0 ${shape.width} ${shape.height}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={cx('botanical block h-auto w-full overflow-visible', className)}
      dangerouslySetInnerHTML={{ __html: oliveBranch(shape) }}
    />
  );
}

/** The small sprig of empty states and card feet. */
export function Sprig({ className }: { className?: string }) {
  return (
    <OliveBranch
      width={160}
      height={64}
      leaves={9}
      fruits={2}
      seed={11}
      scale={1.6}
      className={cx('max-w-28 text-text-muted', className)}
    />
  );
}
