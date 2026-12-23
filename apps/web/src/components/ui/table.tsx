import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx';
import { Skeleton } from './skeleton';

// Desktop density: 36px header, 32px rows. Below 900px lists become cards instead.

export function Table({ className, children, ...props }: ComponentProps<'table'>) {
  return (
    <div className="border border-line bg-surface">
      <table className={cx('w-full border-collapse text-small', className)} {...props}>
        {children}
      </table>
    </div>
  );
}

export function TableHead({ children }: { children: ReactNode }) {
  return (
    <thead className="sticky top-0 z-10 bg-surface shadow-[0_1px_0_var(--color-line-strong)]">
      <tr>{children}</tr>
    </thead>
  );
}

export function Th({
  numeric,
  sort,
  onSort,
  className,
  children,
  ...props
}: ComponentProps<'th'> & {
  numeric?: boolean;
  /** Present on a sortable column; null when another column orders the table. */
  sort?: 'ascending' | 'descending' | null;
  onSort?: () => void;
}) {
  const Icon = sort === 'ascending' ? ArrowUp : sort === 'descending' ? ArrowDown : ArrowUpDown;
  return (
    <th
      scope="col"
      aria-sort={sort ?? undefined}
      className={cx(
        'h-9 px-3 text-left text-caption font-normal whitespace-nowrap text-text-muted',
        numeric && 'text-right',
        className,
      )}
      {...props}
    >
      {onSort ? (
        <button
          type="button"
          onClick={onSort}
          className={cx(
            'inline-flex h-7 items-center gap-1 rounded-s hover:text-text',
            sort && 'text-text',
          )}
        >
          {children}
          <Icon size={14} aria-hidden="true" className={cx(!sort && 'opacity-50')} />
        </button>
      ) : (
        children
      )}
    </th>
  );
}

export function Tr({
  selected,
  className,
  ...props
}: ComponentProps<'tr'> & { selected?: boolean }) {
  return (
    <tr
      aria-selected={selected}
      className={cx(
        'border-t border-line-soft first:border-t-0',
        selected && 'bg-accent-soft',
        className,
      )}
      {...props}
    />
  );
}

export function Td({ numeric, className, ...props }: ComponentProps<'td'> & { numeric?: boolean }) {
  return (
    <td
      className={cx('h-8 px-3 whitespace-nowrap', numeric && 'text-right tabular-nums', className)}
      {...props}
    />
  );
}

/** Household row: 36px on the group fill. */
export function GroupRow({ className, ...props }: ComponentProps<'tr'>) {
  return (
    <tr
      className={cx('border-t border-line-strong bg-surface-group [&>*]:h-9', className)}
      {...props}
    />
  );
}

/** Shown above the table while rows are selected. */
export function SelectionBar({ count, children }: { count: ReactNode; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-live="polite"
      className="mb-3 flex flex-wrap items-center gap-3 rounded-m bg-accent-soft px-3 py-2 text-small"
    >
      <span className="mr-auto tabular-nums">{count}</span>
      {children}
    </div>
  );
}

export function SkeletonRows({ rows = 5, columns }: { rows?: number; columns: number }) {
  return Array.from({ length: rows }, (_, row) => (
    <Tr key={row} aria-hidden="true">
      {Array.from({ length: columns }, (_, column) => (
        <Td key={column}>
          <Skeleton className={cx('h-3', column === 0 ? 'w-40' : 'w-16')} />
        </Td>
      ))}
    </Tr>
  ));
}
