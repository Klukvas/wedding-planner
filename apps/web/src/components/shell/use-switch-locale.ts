'use client';

import type { Locale } from '@wp/config/locales';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { api } from '@/lib/api/client';
import { setLocaleCookie } from '@/lib/locale-cookie';

/** The cookie decides what this browser shows; a signed-in profile remembers it for mail. */
export function useSwitchLocale(signedIn: boolean) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const change = (locale: Locale) => {
    setLocaleCookie(locale);
    if (signedIn) {
      // The page changes language either way; a failed profile update is not worth a message.
      void api('/auth/me', { method: 'PATCH', body: { locale }, keepalive: true }).catch(() => {});
    }
    startTransition(() => router.refresh());
  };
  return { change, pending };
}
