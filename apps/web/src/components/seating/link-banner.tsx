'use client';

import { CloudOff, LogIn, ShieldOff, WifiOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Link } from '@/lib/floor/failure';

const ICONS = {
  offline: WifiOff,
  server: CloudOff,
  busy: CloudOff,
  signed_out: LogIn,
  wrong_account: LogIn,
  no_access: ShieldOff,
};

/** Why changes are not reaching the server, and what becomes of them. */
export function LinkBanner({ link }: { link: Link }) {
  const t = useTranslations('seating.link');
  if (link === 'ok') return null;
  const otherAccount = link === 'wrong_account';
  const Icon = ICONS[link];
  return (
    <p
      role="status"
      data-testid="link-banner"
      className="flex flex-wrap items-center gap-x-2 bg-warn-soft px-4 py-2 text-small text-warn"
    >
      <Icon size={16} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 flex-[1_1_16rem]">{t(link)}</span>
      {link === 'signed_out' || otherAccount ? (
        // A new tab keeps this one, and the edits waiting in it.
        <a
          href={otherAccount ? '/app' : '/login'}
          target="_blank"
          rel="noopener"
          className="inline-flex min-h-11 min-w-11 max-w-full items-center justify-center font-medium underline underline-offset-3"
        >
          {t(otherAccount ? 'openAccount' : 'signIn')}
        </a>
      ) : null}
    </p>
  );
}
