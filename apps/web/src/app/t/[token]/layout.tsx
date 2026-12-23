import type { ReactNode } from 'react';

/** Marks guest pages for the styles (see base.css), without adding to their scripts. */
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div data-guest className="contents">
      {children}
    </div>
  );
}
