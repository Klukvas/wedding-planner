'use client';

import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';

interface Availability {
  message: string | null;
  manual?: string;
  studioLinks?: 'open' | 'closed' | 'unknown';
}

const Context = createContext<Availability>({ message: null });

/** Locked screens get the same explanation without loading the billing dictionary. */
export function SalesNoticeProvider({
  children,
  ...value
}: Availability & { children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const useStudioLinks = () => useContext(Context).studioLinks ?? 'open';

export function useSalesNoticeFocus<T extends HTMLElement>(refused: boolean) {
  const notice = useRef<T>(null);
  useEffect(() => {
    if (refused) notice.current?.focus();
  }, [refused]);
  return notice;
}

export function useSalesNotice(seating = false) {
  const { message, manual } = useContext(Context);
  return seating && message && manual ? `${message} ${manual}` : message;
}

export function SalesNotice({ children }: { children: string }) {
  return <span className="min-w-0 text-small wrap-anywhere">{children}</span>;
}
