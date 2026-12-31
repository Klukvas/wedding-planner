'use client';

import * as RadixTabs from '@radix-ui/react-tabs';
import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx';

// 1px rule under the row, 2px ink under the current tab. The row scrolls when tabs do not fit.
const list =
  'flex gap-6 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-line-strong)] [scrollbar-width:none] max-md:gap-4';
const tab =
  'inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 border-b-2 border-transparent whitespace-nowrap text-text-muted transition-colors -outline-offset-2 hover:text-text';
const current =
  'data-[state=active]:border-action data-[state=active]:font-medium data-[state=active]:text-text aria-[current=page]:border-action aria-[current=page]:font-medium aria-[current=page]:text-text';

function Count({ value }: { value: number | undefined }) {
  return value === undefined ? null : (
    <span className="text-caption font-normal tabular-nums">{value}</span>
  );
}

/** Switches the scope of one view; arrow keys move between tabs. */
export function Tabs({ className, ...props }: ComponentProps<typeof RadixTabs.Root>) {
  // As a grid or flex child it would otherwise grow as wide as all its tabs.
  return <RadixTabs.Root className={cx('min-w-0', className)} {...props} />;
}
export const TabPanel = RadixTabs.Content;

export function TabList({
  className,
  ...props
}: ComponentProps<typeof RadixTabs.List> & { 'aria-label': string }) {
  return <RadixTabs.List className={cx(list, className)} {...props} />;
}

export function Tab({
  count,
  children,
  className,
  ...props
}: ComponentProps<typeof RadixTabs.Trigger> & { count?: number }) {
  return (
    <RadixTabs.Trigger className={cx(tab, current, className)} {...props}>
      {children}
      <Count value={count} />
    </RadixTabs.Trigger>
  );
}

/** The same look for tabs that are pages of their own. */
export function NavTabs({
  label,
  items,
  className,
}: {
  label: string;
  items: readonly { href: string; label: ReactNode; current: boolean; count?: number }[];
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cx('min-w-0', className)}>
      <ul className={list}>
        {items.map((item) => (
          <li key={item.href} className="flex">
            <Link
              href={item.href}
              aria-current={item.current ? 'page' : undefined}
              className={cx(tab, current)}
            >
              {item.label}
              <Count value={item.count} />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
