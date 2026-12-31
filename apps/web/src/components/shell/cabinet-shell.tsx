'use client';

import { ChevronsUpDown, CircleUserRound, Menu as MenuIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Monogram } from '@/components/ui/avatar';
import { cx } from '@/components/ui/cx';
import { IconButton } from '@/components/ui/icon-button';
import { Sheet } from '@/components/ui/sheet';
import { Wordmark } from '@/components/ui/wordmark';
import { splitTabs, type NavKey } from '@/lib/nav';
import { GuardedLink } from '@/lib/unsaved';
import { AccountMenu, type ShellUser } from './account-menu';
import { NAV_ICONS } from './nav-icons';
import { VerifyBanner } from './verify-banner';

/** Pages whose editor covers the whole window, the menu included. */
const FULL_SCREEN = /^\/(app\/w\/[^/]+\/seating|studio\/halls\/[^/]+)$/;

export interface ShellItem {
  key: NavKey;
  href: string;
  tab?: number;
  foot?: boolean;
}

/** Whose cabinet this is: a wedding (two names, ring) or a studio (square). */
export interface ShellIdentity {
  title: string;
  subtitle: string;
  names: readonly [string] | readonly [string, string];
  shape?: 'round' | 'square';
  href: string;
}

export interface CabinetShellProps {
  brandName: string;
  identity: ShellIdentity;
  items: readonly ShellItem[];
  user: ShellUser;
  /** Replaces the product name at the foot of the sidebar: a plan, a studio's credit. */
  credit?: ReactNode;
  children: ReactNode;
}

// Short forms for the narrow tab bar.
const SHORT = {
  seating: 'seatingShort',
  halls: 'hallsShort',
  settings: 'settingsShort',
} as const;

export function CabinetShell(props: CabinetShellProps) {
  const { brandName, identity, items, user, credit, children } = props;
  const t = useTranslations('nav');
  const common = useTranslations('common');
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  // Nobody can reach the menu under the floor editor, and loading every other page ahead of
  // time slows the plan down while it opens. Undefined leaves the usual behaviour.
  const prefetch = FULL_SCREEN.test(pathname) ? false : undefined;
  const isCurrent = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const { tabs, more } = splitTabs(items);
  const short = (key: NavKey) => t(key in SHORT ? SHORT[key as keyof typeof SHORT] : key);

  const sideLink = (item: ShellItem) => {
    const Icon = NAV_ICONS[item.key];
    return (
      <li key={item.key}>
        <GuardedLink
          href={item.href}
          prefetch={prefetch}
          aria-current={isCurrent(item.href) ? 'page' : undefined}
          className="flex h-9 items-center gap-3 rounded-m px-2.5 text-text-secondary transition-colors hover:bg-surface-sunken aria-[current=page]:bg-plate aria-[current=page]:font-medium aria-[current=page]:text-plate-text"
        >
          <Icon size={18} aria-hidden="true" />
          {t(item.key)}
        </GuardedLink>
      </li>
    );
  };

  // A surname too long for the column beside the monogram gets the whole width under it.
  const longWord = identity.title.split(/[\s-]+/).some((word) => word.length > 14);
  const identityLink = (className: string, subtitle: boolean) => (
    <GuardedLink
      href={identity.href}
      prefetch={prefetch}
      className={cx(
        'flex min-h-11 min-w-0 gap-3 rounded-m',
        subtitle && longWord ? 'flex-col items-start' : 'items-center',
        className,
      )}
    >
      <Monogram names={identity.names} connector={common('and')} shape={identity.shape} />
      <span className="max-w-full min-w-0">
        {/* The phone header has a fixed height; the sidebar can take the whole of long names. */}
        <span className="block font-medium break-words max-md:line-clamp-2 max-md:text-body-touch">
          {identity.title}
        </span>
        {subtitle ? (
          <span className="block text-caption text-text-muted tabular-nums">
            {identity.subtitle}
          </span>
        ) : null}
      </span>
    </GuardedLink>
  );

  const tabClass =
    'group flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-1 text-micro text-text-muted -outline-offset-4 aria-[current=page]:font-medium aria-[current=page]:text-text';
  // The current tab shows a plate behind its icon, with the label left light under it.
  const tabIcon =
    'flex h-6 w-12 items-center justify-center rounded-pill group-aria-[current=page]:bg-plate group-aria-[current=page]:text-plate-text';

  return (
    <div className="md:grid md:grid-cols-[var(--sidebar-width)_minmax(0,1fr)]">
      <a
        href="#content"
        className="sr-only z-50 rounded-m bg-text px-4 py-3 text-text-on-ink focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {common('skipToContent')}
      </a>

      {/* The menu is the dark tone: the tokens inside swap, so links, menu and wordmark need no colours of their own. */}
      <header className="tone-dark sticky top-0 hidden h-dvh flex-col overflow-y-auto px-3 py-4 md:flex">
        {identityLink('mb-5 px-1', true)}
        <nav aria-label={t('main')} className="flex flex-1 flex-col">
          <ul className="grid gap-0.5">{items.filter((item) => !item.foot).map(sideLink)}</ul>
          <ul className="mt-auto grid gap-0.5 pt-4">
            {items.filter((item) => item.foot).map(sideLink)}
          </ul>
        </nav>
        <AccountMenu
          user={user}
          side="top"
          align="start"
          trigger={
            <button
              type="button"
              aria-label={`${t('accountMenu')}: ${user.name}`}
              className="mt-0.5 flex h-11 w-full items-center gap-3 rounded-m px-2.5 text-left text-text-secondary hover:bg-surface-sunken"
            >
              <CircleUserRound size={18} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{user.name}</span>
              <ChevronsUpDown size={14} aria-hidden="true" className="text-text-muted" />
            </button>
          }
        />
        <div className="mt-4 border-t border-line px-2.5 pt-4">
          {credit ?? <Wordmark name={brandName} small className="text-text-muted" />}
        </div>
      </header>

      <div className="min-w-0">
        <header className="flex h-14 items-center justify-between gap-3 border-b border-line pr-2 pl-4 md:hidden">
          {identityLink('flex-1', false)}
          <AccountMenu
            user={user}
            trigger={<IconButton icon={CircleUserRound} label={t('accountMenu')} />}
          />
        </header>
        <main
          id="content"
          tabIndex={-1}
          className="px-4 pt-5 pb-[calc(var(--tabbar-height)+32px+env(safe-area-inset-bottom))] outline-none md:px-10 md:pt-8 md:pb-12"
        >
          {user.emailVerified ? null : <VerifyBanner email={user.email} />}
          {children}
        </main>
      </div>

      <nav
        aria-label={t('main')}
        data-cabinet-tabbar=""
        className="tone-dark fixed inset-x-0 bottom-0 z-30 pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <ul className="mx-auto flex h-(--tabbar-height) max-w-140 justify-around">
          {tabs.map((item) => {
            const Icon = NAV_ICONS[item.key];
            return (
              <li key={item.key} className="flex max-w-28 min-w-0 flex-1">
                <GuardedLink
                  href={item.href}
                  prefetch={prefetch}
                  aria-current={isCurrent(item.href) ? 'page' : undefined}
                  className={tabClass}
                >
                  <span className={tabIcon}>
                    <Icon size={20} aria-hidden="true" />
                  </span>
                  <span className="max-w-full truncate">{short(item.key)}</span>
                </GuardedLink>
              </li>
            );
          })}
          {more.length > 0 ? (
            <li className="flex max-w-28 min-w-0 flex-1">
              <Sheet
                title={t('more')}
                open={moreOpen}
                onOpenChange={setMoreOpen}
                trigger={
                  <button
                    type="button"
                    aria-current={more.some((i) => isCurrent(i.href)) ? 'page' : undefined}
                    className={tabClass}
                  >
                    <span className={tabIcon}>
                      <MenuIcon size={20} aria-hidden="true" />
                    </span>
                    {t('more')}
                  </button>
                }
              >
                <nav aria-label={t('more')}>
                  <ul>
                    {more.map((item) => {
                      const Icon = NAV_ICONS[item.key];
                      return (
                        <li key={item.key} className="border-t border-line first:border-t-0">
                          <GuardedLink
                            href={item.href}
                            prefetch={prefetch}
                            onClick={() => setMoreOpen(false)}
                            aria-current={isCurrent(item.href) ? 'page' : undefined}
                            className="flex h-12 items-center gap-3 rounded-m px-2 text-body-touch text-text-secondary aria-[current=page]:bg-plate aria-[current=page]:font-medium aria-[current=page]:text-plate-text"
                          >
                            <Icon size={20} aria-hidden="true" />
                            {t(item.key)}
                          </GuardedLink>
                        </li>
                      );
                    })}
                  </ul>
                </nav>
              </Sheet>
            </li>
          ) : null}
        </ul>
      </nav>
    </div>
  );
}
