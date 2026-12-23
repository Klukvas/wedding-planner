'use client';

import { api, ApiError } from '@/lib/api/client';
import { useToast } from '@/components/ui/toast';
import { useErrorText } from '@/lib/query/use-error-text';

export function useSignOut() {
  const toast = useToast();
  const errorText = useErrorText();
  return async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch (error) {
      // An already ended session is what was asked for.
      if (!(error instanceof ApiError && error.code === 'unauthenticated')) {
        toast({ tone: 'error', message: errorText(error) });
        return;
      }
    }
    // A full load drops every cached piece of the account.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load drops cached account data
    window.location.assign('/login');
  };
}
