import { useLayoutEffect, useState } from 'react';

export function focusInvalidField() {
  const dialog =
    document.activeElement?.closest('[role="dialog"]') ??
    document.querySelector('[role="dialog"]:not([aria-hidden="true"])');
  requestAnimationFrame(() => {
    const field = dialog?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
    field?.focus();
    field?.scrollIntoView({ block: 'center' });
  });
}

// Mutation state can be reset and React can batch two submits before the next render.
// Only the dialog that started the write may act on its reply.
export function dialogSave(setSaving: (saving: boolean) => void) {
  let active: symbol | null = null;
  return {
    busy: () => active !== null,
    /** A choice made while a write is out would change the draft the reply belongs to. */
    idle<A extends unknown[]>(change: (...args: A) => void) {
      return (...args: A) => {
        if (active === null) change(...args);
      };
    },
    discard: () => {
      active = null;
    },
    async run<T>(
      write: () => Promise<T>,
      success: (reply: T) => void,
      failure: (error: unknown) => void | Promise<void>,
    ) {
      if (active) return;
      const attempt = Symbol();
      active = attempt;
      setSaving(true);
      try {
        const reply = await write();
        if (active === attempt) success(reply);
      } catch (error) {
        if (active === attempt) await failure(error);
      } finally {
        if (active === attempt) {
          active = null;
          setSaving(false);
        }
      }
    },
  };
}

export function useDialogSave() {
  const [saving, setSaving] = useState(false);
  const [submission] = useState(() => dialogSave(setSaving));
  useLayoutEffect(() => submission.discard, [submission]);
  return { saving, ...submission };
}
