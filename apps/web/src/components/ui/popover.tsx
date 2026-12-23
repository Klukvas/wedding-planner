'use client';

import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactNode } from 'react';
import { cx } from './cx';

export const surfaceClass =
  'anim-pop z-50 rounded-l border border-line-strong bg-surface shadow-lift';

/** `trigger` must be a single focusable element. */
export function Popover({
  trigger,
  label,
  align = 'start',
  className,
  children,
  ...root
}: RadixPopover.PopoverProps & {
  trigger: ReactNode;
  label: string;
  align?: 'start' | 'center' | 'end';
  className?: string;
}) {
  return (
    <RadixPopover.Root {...root}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          aria-label={label}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className={cx(surfaceClass, 'w-72 max-w-[calc(100vw-16px)] p-4', className)}
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
