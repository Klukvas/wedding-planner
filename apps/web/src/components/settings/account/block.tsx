import type { ReactNode } from 'react';

/** A labelled band: what it is on the left, the controls on the right. */
export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-3 wrap-anywhere border-t border-line py-6 first:border-t-0 first:pt-0 md:grid-cols-[200px_minmax(0,420px)] md:gap-8">
      <h2 className="font-display text-display-s">{title}</h2>
      <div className="grid justify-items-start gap-3">{children}</div>
    </section>
  );
}
