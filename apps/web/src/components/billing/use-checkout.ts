'use client';

import { useMutation } from '@tanstack/react-query';
import type { CheckoutDto, CheckoutOpenDetails } from '@wp/core/contracts/billing';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { useProblemText } from '@/components/access/problem-text';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { salesDisabled } from './checkout';

export interface Selection {
  planKey?: string;
  interval?: 'month' | 'year';
  currency: string;
}

const openDetails = (error: unknown): CheckoutOpenDetails | null => {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const details = error.details as CheckoutOpenDetails | undefined;
  return details?.reason === 'checkout_open' ? details : null;
};

/**
 * Opens a payment page and sends the browser there. The button stays busy until the page is
 * gone, so a second press cannot open a second one; coming back with the back button restores
 * the page from memory and has to release it.
 */
export function useCheckout(path: string, onReturn: () => void, enabled: boolean) {
  const t = useTranslations('billing.errors');
  const problem = useProblemText();
  const inFlight = useRef(false);
  const [conflict, setConflict] = useState<{
    open: CheckoutOpenDetails;
    wanted: Selection;
  } | null>(null);
  const mutation = useMutation({
    meta: { silent: true },
    mutationFn: (body: Selection & { replace?: boolean }) =>
      api<CheckoutDto>(path, { method: 'POST', body }),
    onError: (error, body) => {
      inFlight.current = false;
      const open = openDetails(error);
      if (open) setConflict({ open, wanted: body });
      if (salesDisabled(error)) onReturn();
    },
  });

  const { reset } = mutation;
  useEffect(() => {
    if (!enabled) {
      reset();
      inFlight.current = false;
      return;
    }
    const shown = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      inFlight.current = false;
      reset();
      setConflict(null);
      onReturn();
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, [reset, onReturn, enabled]);

  const start = (body: Selection & { replace?: boolean }) => {
    if (!enabled || inFlight.current) return;
    inFlight.current = true;
    setConflict(null);
    // A per-call callback is dropped when the page unmounts or the mutation is reset.
    mutation.mutate(body, { onSuccess: ({ url }) => window.location.assign(url) });
  };

  const { error } = mutation;
  let message: string | null = null;
  if (error && !openDetails(error)) {
    const code = error instanceof ApiError ? error.code : null;
    message =
      code === 'unavailable'
        ? t('providerDown')
        : code === 'not_configured'
          ? t('notSold')
          : problem(error);
  }

  return {
    start,
    closed: salesDisabled(error),
    busy: mutation.isPending || mutation.isSuccess,
    error: message,
    conflict,
    dismiss: () => setConflict(null),
  };
}
