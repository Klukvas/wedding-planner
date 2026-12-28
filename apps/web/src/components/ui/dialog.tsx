'use client';

import * as Alert from '@radix-ui/react-alert-dialog';
import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useState, type ReactNode } from 'react';
import { Button } from './button';
import { cx } from './cx';
import { IconButton } from './icon-button';

export const scrimClass = 'anim-fade fixed inset-0 z-40 bg-scrim';
const content =
  'anim-dialog fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] flex-col overflow-y-auto rounded-l bg-surface p-6 shadow-lift';
const narrow = 'max-w-110';
const title = 'min-w-0 font-display text-display-s wrap-anywhere';
const description = 'mt-2 text-body wrap-anywhere text-text-secondary';
// Stacked on phones with the primary action on top.
const footer = 'mt-6 flex flex-col-reverse gap-2 md:flex-row md:justify-end';

export interface FocusTarget {
  readonly isConnected: boolean;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  focus(options?: { preventScroll?: boolean }): void;
  closest?(selector: string): FocusTarget | null;
}

export interface FocusPage {
  readonly body: unknown;
  readonly activeElement: unknown;
  querySelector(selector: string): FocusTarget | null;
}

/** What had focus lately, newest last. A dialog opened by state alone has no trigger to go by. */
const recent: HTMLElement[] = [];

function remember(node: Element | null | undefined) {
  if (!(node instanceof HTMLElement) || node === document.body) return;
  // Menu rows and focus guards are gone by the time a dialog opened from them closes.
  if (node.closest('[role="menu"], [role="listbox"], [data-radix-focus-guard]')) return;
  recent.push(node);
  if (recent.length > 20) recent.shift();
}

if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (event) => remember(event.target as Element), true);
  // Not every browser focuses a button that was clicked.
  document.addEventListener(
    'pointerdown',
    (event) => remember((event.target as Element).closest?.('button, a[href], [tabindex]')),
    true,
  );
}

export function openerOf<T>(
  history: readonly T[],
  dialog: { contains(node: T): boolean },
): T | null {
  return history.findLast((node) => !dialog.contains(node)) ?? null;
}

/**
 * Back to whatever opened the dialog; when that is gone, or goes a moment later as a deleted row
 * does, to the page content instead of the top of the document.
 */
export function returnFocus(
  opener: FocusTarget | null,
  page: FocusPage,
  watch: (onChange: () => void) => () => void,
): void {
  // Something else has already taken it.
  if (page.activeElement !== page.body) return;
  // The dialog the opener sits in, when this one was opened from another.
  const layer = opener?.closest?.('[role="dialog"], [role="alertdialog"]') ?? null;
  const toContent = () => {
    const content = layer?.isConnected ? layer : page.querySelector('main');
    if (!content) return;
    if (!content.hasAttribute('tabindex')) content.setAttribute('tabindex', '-1');
    content.focus({ preventScroll: true });
  };
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  if (!opener || page.activeElement !== opener) return toContent();
  const stop = watch(() => {
    if (page.activeElement !== opener && page.activeElement !== page.body) return stop();
    if (opener.isConnected) return;
    stop();
    // The dialog around it closed too: its own return comes a moment later and must not find the
    // focus already taken.
    if (layer && !layer.isConnected) return;
    toContent();
  });
}

function watchPage(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

/**
 * Reads the opener once for each content element. Radix detaches and re-attaches the content's ref
 * on later renders, a nested confirmation among them, and by then the newest focus outside the
 * dialog is not what opened it.
 */
export function openerHolder<T extends { contains(node: T): boolean }>(history: readonly T[]) {
  let content: T | null = null;
  let opener: T | null = null;
  return {
    attach(node: T | null) {
      if (!node || node === content) return;
      content = node;
      opener = openerOf(history, node);
    },
    current: () => opener,
  };
}

/** Props for a dialog's content element. */
export function useFocusReturn() {
  const [holder] = useState(() => openerHolder<HTMLElement>(recent));
  const onCloseAutoFocus = useCallback(
    (event: Event) => {
      event.preventDefault();
      returnFocus(holder.current(), document, watchPage);
    },
    [holder],
  );
  return { ref: holder.attach, onCloseAutoFocus };
}

export interface DialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A single focusable element that opens the dialog. */
  trigger?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  /** `wide` holds two columns side by side on a laptop. */
  size?: 'default' | 'wide';
}

export function Dialog(props: DialogProps) {
  const t = useTranslations('common');
  const focusReturn = useFocusReturn();
  return (
    <RadixDialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      {props.trigger ? <RadixDialog.Trigger asChild>{props.trigger}</RadixDialog.Trigger> : null}
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={scrimClass} />
        <RadixDialog.Content
          {...focusReturn}
          className={cx(content, props.size === 'wide' ? 'max-w-180' : narrow)}
          {...(props.description ? {} : { 'aria-describedby': undefined })}
        >
          <div className="flex items-start justify-between gap-4">
            <RadixDialog.Title className={title}>{props.title}</RadixDialog.Title>
            <RadixDialog.Close asChild>
              <IconButton icon={X} label={t('close')} className="-mt-2 -mr-2" />
            </RadixDialog.Close>
          </div>
          {props.description ? (
            <RadixDialog.Description className={description}>
              {props.description}
            </RadixDialog.Description>
          ) : null}
          {props.children ? <div className="mt-4">{props.children}</div> : null}
          {props.footer ? <div className={footer}>{props.footer}</div> : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export const DialogClose = RadixDialog.Close;

/** For destructive or irreversible actions; the confirm label names the action. */
export function ConfirmDialog({
  open,
  onOpenChange,
  trigger,
  title: heading,
  description: body,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  onConfirm,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  /** The dialog stays open with a ring until this settles, and stays open if it throws. */
  onConfirm: () => void | Promise<unknown>;
}) {
  const t = useTranslations('common');
  const [inner, setInner] = useState(false);
  const [busy, setBusy] = useState(false);
  const focusReturn = useFocusReturn();
  const shown = open ?? inner;
  const setShown = (next: boolean) => {
    if (busy) return;
    setInner(next);
    onOpenChange?.(next);
  };
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      setInner(false);
      onOpenChange?.(false);
    } catch {
      // Whoever performs the action reports the failure; the dialog stays for another try.
    } finally {
      setBusy(false);
    }
  };
  return (
    <Alert.Root open={shown} onOpenChange={setShown}>
      {trigger ? <Alert.Trigger asChild>{trigger}</Alert.Trigger> : null}
      <Alert.Portal>
        <Alert.Overlay className={scrimClass} />
        <Alert.Content {...focusReturn} className={cx(content, narrow)}>
          <Alert.Title className={title}>{heading}</Alert.Title>
          <Alert.Description className={description}>{body}</Alert.Description>
          <div className={footer}>
            <Alert.Cancel asChild>
              <Button disabled={busy}>{cancelLabel ?? t('cancel')}</Button>
            </Alert.Cancel>
            <Button variant={tone} loading={busy} onClick={() => void confirm()}>
              {confirmLabel}
            </Button>
          </div>
        </Alert.Content>
      </Alert.Portal>
    </Alert.Root>
  );
}
