'use client';

import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '@/components/ui/cx';

/** Fields most people never need, one click away. */
export function Disclosure({
  summary,
  defaultOpen,
  className,
  children,
}: {
  summary: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <details className={cx('group', className)} open={defaultOpen}>
      <summary className="inline-flex min-h-8 list-none items-center gap-1.5 rounded-s text-small text-accent max-md:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          size={16}
          aria-hidden="true"
          className="transition-transform duration-(--duration-press) group-open:rotate-90"
        />
        {summary}
      </summary>
      <div className="grid gap-4 pt-2">{children}</div>
    </details>
  );
}
