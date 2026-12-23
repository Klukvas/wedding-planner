import type { ReactNode } from 'react';
import { Sprig } from '@/components/botanical/olive-branch';

/** Not found, failure: a short sentence on the sheet, never a bare code. */
export function StatusPage({
  title,
  body,
  note,
  children,
}: {
  title: string;
  body: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="grid w-full max-w-md justify-items-center text-center">
        <Sprig className="mb-6 w-28" />
        <h1 className="font-display text-display-l">{title}</h1>
        <p className="mt-3 max-w-sm text-body-touch text-text-secondary">{body}</p>
        <div className="mt-8 flex flex-wrap justify-center gap-2">{children}</div>
        {note ? <p className="mt-6 text-caption text-text-muted">{note}</p> : null}
      </div>
    </main>
  );
}
