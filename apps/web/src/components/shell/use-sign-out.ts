'use client';

import { api, ApiError } from '@/lib/api/client';
import { useToast } from '@/components/ui/toast';
import { clearJournals } from '@/lib/floor/journal';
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
    // Unsent plan edits stay through an ended session, but not past signing out on a shared device.
    clearJournals();
    // A full load drops every cached piece of the account.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load drops cached account data
    window.location.assign('/login');
  };
}
