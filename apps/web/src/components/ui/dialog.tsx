'use client';

import * as Alert from '@radix-ui/react-alert-dialog';
import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Button } from './button';
import { IconButton } from './icon-button';

export const scrimClass = 'anim-fade fixed inset-0 z-40 bg-scrim';
const content =
  'anim-dialog fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] max-w-110 flex-col overflow-y-auto rounded-l bg-surface p-6 shadow-lift';
const title = 'font-display text-display-s';
const description = 'mt-2 text-body text-text-secondary';
// Stacked on phones with the primary action on top.
const footer = 'mt-6 flex flex-col-reverse gap-2 md:flex-row md:justify-end';

export interface DialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A single focusable element that opens the dialog. */
  trigger?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}

export function Dialog(props: DialogProps) {
  const t = useTranslations('common');
  return (
    <RadixDialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      {props.trigger ? <RadixDialog.Trigger asChild>{props.trigger}</RadixDialog.Trigger> : null}
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={scrimClass} />
        <RadixDialog.Content
          className={content}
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
        <Alert.Content className={content}>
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
