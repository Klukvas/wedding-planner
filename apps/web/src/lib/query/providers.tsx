'use client';

import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ToastProvider, useToast } from '@/components/ui/toast';
import { api } from '../api/client';
import { ApiError } from '../api/error';
import { UnsavedChangesProvider } from '../unsaved';
import { useErrorText } from './use-error-text';

declare module '@tanstack/react-query' {
  interface Register {
    /** `silent`: the screen shows the failure itself, so no toast. */
    mutationMeta: { silent?: boolean };
  }
}

/** The session ended while the page was open: sign in again and come back. */
function signInAgain(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.code !== 'unauthenticated') return false;
  const next = encodeURIComponent(window.location.pathname + window.location.search);
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load drops cached account data
  window.location.assign(`/login?next=${next}`);
  return true;
}

// Only a lost connection or a server fault is worth repeating; a refusal stays a refusal.
const worthRetrying = (failures: number, error: unknown) =>
  failures < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500);

function QueryProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const errorText = useErrorText();
  const [client] = useState(
    () =>
      new QueryClient({
        // "always": offline a request fails at once and says so. The default would queue it,
        // spin forever and send it later, even after the person gave up and pressed cancel.
        defaultOptions: {
          queries: { staleTime: 30_000, retry: worthRetrying, networkMode: 'always' },
          mutations: { networkMode: 'always' },
        },
        queryCache: new QueryCache({ onError: (error) => void signInAgain(error) }),
        mutationCache: new MutationCache({
          onError: (error, _variables, _context, mutation) => {
            if (signInAgain(error) || mutation.meta?.silent) return;
            const message = errorText(error);
            toast({ id: message, tone: 'error', message });
          },
        }),
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/**
 * Server rendering does not move the session's expiry, so the browser asks once itself and
 * again on return to the tab; an ended session also shows up here.
 */
function SessionKeepAlive() {
  useQuery({
    queryKey: ['auth', 'me'],
    queryFn: ({ signal }) => api('/auth/me', { signal }),
    staleTime: 300_000,
  });
  return null;
}

/** Wraps every signed-in cabinet. Guest pages do not need it. */
export function AppProviders({
  children,
  signedIn = true,
}: {
  children: ReactNode;
  /** False only for the developer pages, which have no session. */
  signedIn?: boolean;
}) {
  return (
    <ToastProvider>
      <QueryProvider>
        {signedIn ? <SessionKeepAlive /> : null}
        <UnsavedChangesProvider>{children}</UnsavedChangesProvider>
      </QueryProvider>
    </ToastProvider>
  );
}
