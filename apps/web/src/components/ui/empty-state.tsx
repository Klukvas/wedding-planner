import type { ReactNode } from 'react';
import { cx } from './cx';

/**
 * Left aligned inside the region it replaces: a serif sentence, what to do, one primary action
 * and at most one quiet alternative.
 */
export function EmptyState({
  title,
  description,
  action,
  alternative,
  ornament,
  level = 2,
  className,
}: {
  title: ReactNode;
  description: ReactNode;
  action?: ReactNode;
  alternative?: ReactNode;
  /** A sprig on couple screens. */
  ornament?: ReactNode;
  /** 1 when the empty state is the whole page. */
  level?: 1 | 2;
  className?: string;
}) {
  const Title = level === 1 ? 'h1' : 'h2';
  return (
    <div className={cx('grid max-w-md justify-items-start py-8', className)}>
      {ornament ? <div className="mb-4 w-28">{ornament}</div> : null}
      <Title className="font-display text-display-s">{title}</Title>
      <p className="mt-1 text-text-muted">{description}</p>
      {action || alternative ? (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {action}
          {alternative}
        </div>
      ) : null}
    </div>
  );
}
