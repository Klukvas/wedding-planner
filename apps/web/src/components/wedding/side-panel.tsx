'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cx } from '@/components/ui/cx';
import { ConfirmDialog, scrimClass } from '@/components/ui/dialog';
import { IconButton } from '@/components/ui/icon-button';

const MARK = 'wpPanel';
const inPanelEntry = () =>
  Boolean((window.history.state as Record<string, unknown> | null)?.[MARK]);
const pushPanelEntry = () =>
  window.history.pushState({ ...(window.history.state as object | null), [MARK]: true }, '');
// Shared by all panels, so that one replacing another keeps a single history entry.
let leaving: ReturnType<typeof setTimeout> | undefined;

/** The back button of a phone closes the sheet instead of leaving the page under it. */
function useBackToClose(open: boolean, onBack: () => void) {
  const back = useRef(onBack);
  useEffect(() => {
    back.current = onBack;
  });
  useEffect(() => {
    if (!open) return;
    clearTimeout(leaving);
    if (!inPanelEntry()) pushPanelEntry();
    const onPop = () => {
      if (!inPanelEntry()) back.current();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      // Closed from the page itself: drop the entry. Following a link has already moved on.
      leaving = setTimeout(() => {
        if (inPanelEntry()) window.history.back();
      });
    };
  }, [open]);
}

/**
 * A record opened beside its list: a column on the right with a mouse, a full-height sheet on a
 * phone. Asks before unsaved edits are thrown away and gives focus back to whatever opened it.
 */
export function SidePanel({
  open,
  onClose,
  title,
  meta,
  footer,
  dirty = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /** A line under the title: group, status. */
  meta?: ReactNode;
  footer?: ReactNode;
  dirty?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations('common');
  const opener = useRef<HTMLElement | null>(null);
  const [asking, setAsking] = useState(false);
  const requestClose = () => (dirty ? setAsking(true) : onClose());
  useBackToClose(open, () => {
    // The history entry is already gone; with unsaved input it is put back and we ask.
    if (dirty) {
      pushPanelEntry();
      setAsking(true);
    } else onClose();
  });

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && requestClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={scrimClass} />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            opener.current = document.activeElement as HTMLElement | null;
            // The panel itself takes focus: no field keyboard popping up on a phone. With a
            // mouse, a form that starts empty puts the cursor where typing begins.
            event.preventDefault();
            const panel = event.target as HTMLElement;
            const field = window.matchMedia('(pointer: fine)').matches
              ? panel.querySelector<HTMLElement>('[data-autofocus]')
              : null;
            (field ?? panel).focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (opener.current?.isConnected) opener.current.focus();
          }}
          tabIndex={-1}
          className={cx(
            'fixed inset-x-0 bottom-0 z-50 flex h-[calc(100dvh-12px)] flex-col rounded-t-sheet bg-surface shadow-sheet outline-none',
            'md:inset-y-0 md:right-0 md:left-auto md:h-dvh md:w-130 md:rounded-none md:border-l md:border-line-strong md:shadow-lift',
            'transition-[translate,opacity] duration-(--duration-sheet) ease-spring-sheet starting:translate-y-10 starting:opacity-0 md:starting:translate-x-10 md:starting:translate-y-0',
          )}
        >
          <header className="flex items-start gap-3 border-b border-line px-4 py-3 md:px-6 md:py-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="font-display text-display-s wrap-anywhere">
                {title}
              </Dialog.Title>
              {meta ? (
                <div className="mt-1 flex flex-wrap items-center gap-2 text-small text-text-muted">
                  {meta}
                </div>
              ) : null}
            </div>
            <IconButton icon={X} label={t('close')} onClick={requestClose} className="-mr-2" />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-6 md:px-6">
            {children}
          </div>
          {footer ? (
            <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] md:px-6">
              {footer}
            </footer>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('leaveTitle')}
        description={t('leaveBody')}
        confirmLabel={t('leaveConfirm')}
        cancelLabel={t('stay')}
        onConfirm={onClose}
      />
    </Dialog.Root>
  );
}
