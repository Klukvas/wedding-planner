'use client';

import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { Check, type LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx';
import { surfaceClass } from './popover';

const item =
  'flex min-h-8 cursor-pointer items-center gap-2.5 rounded-s px-2 text-body outline-none select-none data-disabled:cursor-not-allowed data-disabled:opacity-45 data-highlighted:bg-surface-sunken max-md:min-h-11';

/** `trigger` must be a single focusable element. */
export function Menu({
  trigger,
  align = 'start',
  side = 'bottom',
  className,
  children,
}: {
  trigger: ReactNode;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  children: ReactNode;
}) {
  return (
    <Dropdown.Root modal={false}>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align={align}
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className={cx(surfaceClass, 'min-w-52 p-1', className)}
        >
          {children}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

export function MenuItem({
  icon: Icon,
  tone,
  children,
  className,
  ...props
}: ComponentProps<typeof Dropdown.Item> & { icon?: LucideIcon; tone?: 'danger' }) {
  return (
    <Dropdown.Item className={cx(item, tone === 'danger' && 'text-danger', className)} {...props}>
      {/* With asChild the only child must be the element itself, which brings its own icon. */}
      {Icon ? (
        <>
          <Icon size={16} aria-hidden="true" />
          {children}
        </>
      ) : (
        children
      )}
    </Dropdown.Item>
  );
}

export const menuItemClass = item;

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <Dropdown.Label className="px-2 py-1.5 text-caption text-text-muted">{children}</Dropdown.Label>
  );
}

export function MenuSeparator() {
  return <Dropdown.Separator className="-mx-1 my-1 h-px bg-line" />;
}

export function MenuRadioGroup<V extends string>({
  value,
  onValueChange,
  options,
}: {
  value: V;
  onValueChange: (value: V) => void;
  options: readonly { value: V; label: ReactNode; lang?: string }[];
}) {
  return (
    <Dropdown.RadioGroup value={value} onValueChange={(next) => onValueChange(next as V)}>
      {options.map((option) => (
        <Dropdown.RadioItem
          key={option.value}
          value={option.value}
          lang={option.lang}
          className={cx(item, 'justify-between')}
        >
          {option.label}
          <Dropdown.ItemIndicator className="text-accent">
            <Check size={16} aria-hidden="true" />
          </Dropdown.ItemIndicator>
        </Dropdown.RadioItem>
      ))}
    </Dropdown.RadioGroup>
  );
}
