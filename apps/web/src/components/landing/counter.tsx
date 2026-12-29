'use client';

import { useEffect } from 'react';
import { useNonce } from '@/components/ui/nonce';
import { mountCounter, type CounterDocument, type CounterWindow } from '@/lib/metrilark/loader';

/** The optional page counter of the public pages. Renders nothing. */
export function Counter({ projectKey }: { projectKey: string }) {
  // The nonce of the loaded document: a later server render carries one its policy does not know.
  const nonce = useNonce();
  useEffect(
    () =>
      mountCounter(window as unknown as CounterWindow, document as unknown as CounterDocument, {
        key: projectKey,
        nonce,
      }),
    [projectKey, nonce],
  );
  return null;
}
