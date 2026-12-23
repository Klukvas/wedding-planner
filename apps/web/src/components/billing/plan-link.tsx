'use client';

import { useRouter } from 'next/navigation';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { TextLink } from '@/components/ui/button';
import type { LockedSection } from './origin';

interface PlanLink {
  weddingId: string;
  label: string;
}

const Context = createContext<PlanLink | null>(null);

/**
 * Given only where buying would lift a limit: the couple's own wedding on the free plan. The
 * label comes from the server, so locked screens need no billing messages of their own.
 */
export function PlanLinkProvider({
  weddingId,
  label,
  children,
}: PlanLink & { children: ReactNode }) {
  const value = useMemo(() => ({ weddingId, label }), [weddingId, label]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

const href = (weddingId: string, from: LockedSection) => `/app/w/${weddingId}/billing?from=${from}`;

/** Beside the sentence that says what the plan does not include. */
export function UpgradeLink({ from }: { from: LockedSection }) {
  const link = useContext(Context);
  if (!link) return null;
  return <TextLink href={href(link.weddingId, from)}>{link.label}</TextLink>;
}

/** The same way out as the action of a toast. */
export function usePlanAction(from: LockedSection) {
  const link = useContext(Context);
  const router = useRouter();
  return useMemo(
    () =>
      link
        ? { label: link.label, onClick: () => router.push(href(link.weddingId, from)) }
        : undefined,
    [link, router, from],
  );
}
