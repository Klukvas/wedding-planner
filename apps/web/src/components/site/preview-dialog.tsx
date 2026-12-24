'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, type ReactNode } from 'react';

/** Covers the cabinet completely; as a modal dialog the page behind it cannot be reached. */
export function PreviewDialog({
  label,
  back,
  children,
}: {
  label: string;
  /** Where Escape leads. */
  back: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();

  useEffect(() => {
    const element = dialog.current!;
    // Rendered open so the cabinet never flashes; reopened here to make it modal.
    element.close();
    element.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      open
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        router.push(back);
      }}
      className="fixed inset-0 z-50 m-0 h-dvh max-h-none w-full max-w-none overflow-x-hidden overflow-y-auto border-0 p-0"
    >
      {children}
    </dialog>
  );
}
