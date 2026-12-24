import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import type { ReactNode } from 'react';
import type { NAMESPACES } from './messages';

const BASE = ['common', 'errors', 'nav'] as const;

/**
 * Sends only the listed namespaces to the browser, on top of the shared ones. Every section
 * layout with client components wraps its children: <ClientMessages namespaces={['guests']}>.
 */
export async function ClientMessages({
  namespaces = [],
  children,
}: {
  namespaces?: readonly (typeof NAMESPACES)[number][];
  children: ReactNode;
}) {
  const all = await getMessages();
  const picked = Object.fromEntries([...BASE, ...namespaces].map((name) => [name, all[name]]));
  return <NextIntlClientProvider messages={picked}>{children}</NextIntlClientProvider>;
}
