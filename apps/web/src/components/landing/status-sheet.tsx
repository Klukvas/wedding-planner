import type { ReactNode } from 'react';
import { Sprig } from '@/components/botanical/olive-branch';

/** Missing page or failure, set like a card on the table: a sentence and a way on. */
export function StatusSheet({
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
    <main className="mat flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="paper w-full max-w-lg p-2 shadow-lift">
        <div className="grid justify-items-center border border-line-strong px-5 py-12 text-center outline-1 -outline-offset-4 outline-line">
          <Sprig className="mb-6 w-28" />
          <h1 className="font-display text-display-l">{title}</h1>
          <p className="mt-3 max-w-sm text-body-touch text-text-secondary">{body}</p>
          <div className="mt-8 flex flex-wrap justify-center gap-2">{children}</div>
          {note ? <p className="mt-6 text-caption text-text-muted">{note}</p> : null}
        </div>
      </div>
    </main>
  );
}
