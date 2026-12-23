'use client';

import { CloudOff, LogIn, ShieldOff, WifiOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Link } from '@/lib/floor/failure';

const ICONS = {
  offline: WifiOff,
  server: CloudOff,
  busy: CloudOff,
  signed_out: LogIn,
  no_access: ShieldOff,
};

/** Why changes are not reaching the server, and what becomes of them. */
export function LinkBanner({ link }: { link: Link }) {
  const t = useTranslations('seating.link');
  if (link === 'ok') return null;
  const Icon = ICONS[link];
  return (
    <p
      role="status"
      data-testid="link-banner"
      className="flex flex-wrap items-center gap-x-2 bg-warn-soft px-4 py-2 text-small text-warn"
    >
      <Icon size={16} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 flex-1">{t(link)}</span>
      {link === 'signed_out' ? (
        // A new tab keeps this one, and the edits waiting in it.
        <a
          href="/login"
          target="_blank"
          rel="noopener"
          className="inline-flex min-h-8 items-center font-medium underline underline-offset-3 max-md:min-h-11 pointer-coarse:min-h-11"
        >
          {t('signIn')}
        </a>
      ) : null}
    </p>
  );
}
