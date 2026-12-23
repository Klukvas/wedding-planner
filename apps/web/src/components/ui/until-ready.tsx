'use client';

import type { ReactNode } from 'react';
import { useHydrated } from './use-media-query';

/**
 * Server-rendered controls take nothing until React has taken them over: what is typed or ticked
 * before that would be shown but never saved. It must wrap the controls inside their own
 * hydration boundary, so it belongs in a page or a form, not in a layout. `data-wait` keeps the
 * controls looking as they will (base.css).
 */
export function UntilReady({ children }: { children: ReactNode }) {
  const hydrated = useHydrated();
  return (
    <fieldset className="contents" disabled={!hydrated} data-wait={hydrated ? undefined : true}>
      {children}
    </fieldset>
  );
}
