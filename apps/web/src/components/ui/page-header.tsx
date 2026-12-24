import type { ReactNode } from 'react';
import { cx } from './cx';

/** Page title in the display serif with its actions. */
export function PageHeader({
  title,
  description,
  kicker,
  actions,
  rule = false,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** Small line above the title: date, city. */
  kicker?: ReactNode;
  actions?: ReactNode;
  rule?: boolean;
  className?: string;
}) {
  return (
    <header
      className={cx(
        'mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between md:gap-6',
        rule && 'border-b border-line-strong pb-4 md:mb-8 md:pb-6',
        className,
      )}
    >
      <div className="min-w-0">
        {kicker ? <p className="mb-2 text-text-muted tabular-nums">{kicker}</p> : null}
        <h1 className="font-display text-display-l lining-nums">{title}</h1>
        {description ? <p className="mt-1 text-text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

/** Serif section heading with an optional note or link on the right. */
export function SectionHeading({
  title,
  aside,
  id,
  className,
}: {
  title: ReactNode;
  aside?: ReactNode;
  id?: string;
  className?: string;
}) {
  return (
    <div
      className={cx(
        'mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1',
        className,
      )}
    >
      <h2 id={id} className="font-display text-display-s">
        {title}
      </h2>
      {aside ? <div className="text-small text-text-muted">{aside}</div> : null}
    </div>
  );
}
