'use client';

import { cx } from '../ui/cx';
import { OliveBranch } from './olive-branch';

/**
 * The small sprig of empty states and card feet. A client component so that the page data holds
 * a reference to it, not the whole drawing: every page carries its not-found screens.
 */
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
