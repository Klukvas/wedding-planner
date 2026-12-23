'use client';

import { CircleUserRound } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { IconButton } from '@/components/ui/icon-button';
import { Wordmark } from '@/components/ui/wordmark';
import { AccountMenu, type ShellUser } from './account-menu';
import { VerifyBanner } from './verify-banner';

/** The frame of signed-in pages outside any wedding: the list, the account. */
export function SimpleShell({
  brandName,
  user,
  children,
}: {
  brandName: string;
  user: ShellUser;
  children: ReactNode;
}) {
  const t = useTranslations('nav');
  return (
    <>
      <header className="border-b border-line">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-3 pr-2 pl-4 md:h-16 md:px-10">
          <Link href="/app" className="flex min-h-11 items-center rounded-m">
            <Wordmark name={brandName} />
          </Link>
          <AccountMenu
            user={user}
            trigger={<IconButton icon={CircleUserRound} label={t('accountMenu')} />}
          />
        </div>
      </header>
      <main id="content" className="mx-auto max-w-5xl px-4 pt-5 pb-12 md:px-10 md:pt-10">
        {user.emailVerified ? null : <VerifyBanner email={user.email} />}
        {children}
      </main>
    </>
  );
}
