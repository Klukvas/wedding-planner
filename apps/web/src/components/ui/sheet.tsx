'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useRef, type PointerEvent, type ReactNode } from 'react';
import { cx } from './cx';
import { scrimClass, useFocusReturn } from './dialog';
import { IconButton } from './icon-button';

/** Drag distance in px, or speed in px/ms, that closes the sheet. */
const CLOSE_DISTANCE = 120;
const CLOSE_SPEED = 0.6;

const HEIGHTS = {
  content: 'max-h-[calc(100dvh-24px)]',
  half: 'h-[50dvh]',
  full: 'h-[calc(100dvh-24px)]',
};

export interface SheetProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  title: ReactNode;
  height?: keyof typeof HEIGHTS;
  /** False keeps the page behind visible and usable (seating by tap). */
  modal?: boolean;
  /** Pinned under the scrolling body. */
  footer?: ReactNode;
  children: ReactNode;
}

export function Sheet({ height = 'content', modal = true, ...props }: SheetProps) {
  const t = useTranslations('common');
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ y: number; at: number } | null>(null);
  // Most sheets are opened by state alone, so Radix has no trigger to give focus back to.
  const { ref: noteOpener, onCloseAutoFocus } = useFocusReturn();
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      panel.current = node;
      noteOpener(node);
    },
    [noteOpener],
  );

  const move = (offset: number, animate: boolean) => {
    const element = panel.current;
    if (!element) return;
    element.style.transition = animate
      ? 'translate var(--duration-standard) var(--ease-spring-standard)'
      : 'none';
    element.style.translate = offset ? `0 ${offset}px` : '';
  };
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    drag.current = { y: event.clientY, at: event.timeStamp };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const follow = (event: PointerEvent) => {
    if (drag.current) move(Math.max(0, event.clientY - drag.current.y), false);
  };
  const end = (event: PointerEvent) => {
    if (!drag.current) return;
    const distance = event.clientY - drag.current.y;
    const speed = distance / Math.max(1, event.timeStamp - drag.current.at);
    drag.current = null;
    if (distance > CLOSE_DISTANCE || (distance > 24 && speed > CLOSE_SPEED)) close.current?.click();
    else move(0, true);
  };

  return (
    <RadixDialog.Root open={props.open} onOpenChange={props.onOpenChange} modal={modal}>
      {props.trigger ? <RadixDialog.Trigger asChild>{props.trigger}</RadixDialog.Trigger> : null}
      <RadixDialog.Portal>
        {modal ? <RadixDialog.Overlay className={scrimClass} /> : null}
        <RadixDialog.Content
          ref={attach}
          onCloseAutoFocus={onCloseAutoFocus}
          aria-describedby={undefined}
          onInteractOutside={modal ? undefined : (event) => event.preventDefault()}
          className={cx(
            'anim-sheet fixed inset-x-0 bottom-0 z-50 mx-auto flex w-full max-w-140 flex-col rounded-t-sheet bg-surface shadow-sheet outline-none',
            HEIGHTS[height],
          )}
        >
          <div
            onPointerDown={start}
            onPointerMove={follow}
            onPointerUp={end}
            onPointerCancel={end}
            className="cursor-grab touch-none px-4 pt-2 active:cursor-grabbing"
          >
            <div aria-hidden="true" className="mx-auto h-1 w-9 rounded-full bg-line-strong" />
            <div className="flex items-center justify-between gap-4 py-2">
              <RadixDialog.Title className="font-display text-display-s">
                {props.title}
              </RadixDialog.Title>
              <RadixDialog.Close asChild>
                <IconButton ref={close} icon={X} label={t('close')} className="-mr-2 size-11" />
              </RadixDialog.Close>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
            {props.children}
          </div>
          {props.footer ? (
            <div className="border-t border-line px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
              {props.footer}
            </div>
          ) : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
