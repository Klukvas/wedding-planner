'use client';

import { useRouter } from 'next/navigation';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { TextLink } from '@/components/ui/button';
import type { LockedSection } from './origin';
import { SalesNotice, useSalesNotice } from './sales-notice';

interface PlanLink {
  weddingId: string;
  label: string;
}

const Context = createContext<PlanLink | null>(null);

/**
 * A link only where buying would lift a limit: the couple's own wedding on the free plan; null
 * elsewhere. The provider is always there, so the page under it is not rebuilt when that changes
 * while it is open. The label comes from the server, so locked screens need no billing messages
 * of their own.
 */
export function PlanLinkProvider({
  weddingId,
  label,
  children,
}: {
  weddingId: string | null;
  label: string;
  children: ReactNode;
}) {
  const value = useMemo(() => (weddingId ? { weddingId, label } : null), [weddingId, label]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

const href = (weddingId: string, from: LockedSection) => `/app/w/${weddingId}/billing?from=${from}`;

/** Beside the sentence that says what the plan does not include. */
export function UpgradeLink({ from }: { from: LockedSection }) {
  const link = useContext(Context);
  const notice = useSalesNotice(from === 'seating');
  if (notice) return <SalesNotice>{notice}</SalesNotice>;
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
