'use client';

import { setNonce } from 'get-nonce';
import { createContext, useContext, useState, type ReactNode } from 'react';

const NonceContext = createContext<string | undefined>(undefined);

/**
 * Dialogs, sheets and the select list add a <style> while open; the content security policy
 * accepts it only with the nonce of the loaded document.
 */
export function NonceProvider({ nonce, children }: { nonce?: string; children: ReactNode }) {
  // The first value belongs to the document; a later server refresh carries a nonce that the
  // browser's policy does not know.
  const [own] = useState(() => {
    if (typeof window !== 'undefined' && nonce) setNonce(nonce);
    return nonce;
  });
  return <NonceContext value={own}>{children}</NonceContext>;
}

export const useNonce = () => useContext(NonceContext);
