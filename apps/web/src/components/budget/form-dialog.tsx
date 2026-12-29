'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { InlineError } from '@/components/ui/inline-error';
import { useUnsavedChanges } from '@/lib/unsaved';

export interface DeleteAction {
  label: string;
  title: string;
  description: string;
  onConfirm: () => Promise<unknown>;
}

/** A dialog that is one form: enter submits, a failure stays next to the buttons. */
export function FormDialog({
  title,
  dirty,
  pending,
  error,
  submitLabel,
  remove,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  dirty: boolean;
  pending: boolean;
  error: string | null;
  submitLabel?: string;
  remove?: DeleteAction | null;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useTranslations('common');
  const [confirming, setConfirming] = useState(false);
  useUnsavedChanges(dirty);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!pending) onSubmit();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={title}>
      <form noValidate onSubmit={submit} method="post" className="grid grid-cols-1 gap-4">
        {children}
        {error ? <InlineError>{error}</InlineError> : null}
        <div className="mt-2 flex flex-col-reverse gap-2 md:flex-row md:items-center md:justify-end">
          {remove ? (
            <Button
              variant="destructive"
              className="md:mr-auto"
              onClick={() => setConfirming(true)}
            >
              {t('delete')}
            </Button>
          ) : null}
          <DialogClose asChild>
            <Button>{t('cancel')}</Button>
          </DialogClose>
          <Button type="submit" variant="primary" loading={pending}>
            {submitLabel ?? t('save')}
          </Button>
        </div>
      </form>
      {remove ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={remove.title}
          description={remove.description}
          confirmLabel={remove.label}
          onConfirm={remove.onConfirm}
        />
      ) : null}
    </Dialog>
  );
}
