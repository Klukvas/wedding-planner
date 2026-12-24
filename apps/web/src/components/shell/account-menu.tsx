'use client';

import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { LOCALES, type Locale } from '@wp/config/locales';
import { CalendarHeart, LogOut, Store, UserRound } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Menu, MenuItem, MenuLabel, MenuRadioGroup, MenuSeparator } from '@/components/ui/menu';
import { LOCALE_NAMES } from '@/lib/locales';
import { GuardedLink } from '@/lib/unsaved';
import { useSignOut } from './use-sign-out';
import { useSwitchLocale } from './use-switch-locale';

export interface ShellUser {
  name: string;
  email: string;
  emailVerified: boolean;
  hasStudio: boolean;
}

export function AccountMenu({
  user,
  trigger,
  side = 'bottom',
  align = 'end',
}: {
  user: ShellUser;
  trigger: ReactNode;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
}) {
  const t = useTranslations('nav');
  const common = useTranslations('common');
  const locale = useLocale() as Locale;
  const { change } = useSwitchLocale(true);
  const signOut = useSignOut();
  const link = (href: string, label: string, Icon: typeof UserRound) => (
    <MenuItem asChild>
      <GuardedLink href={href}>
        <Icon size={16} aria-hidden="true" />
        {label}
      </GuardedLink>
    </MenuItem>
  );
  return (
    <Menu trigger={trigger} side={side} align={align} className="w-60">
      <Dropdown.Label className="px-2 py-1.5">
        <span className="block truncate font-medium">{user.name}</span>
        <span className="block truncate text-caption text-text-muted">{user.email}</span>
      </Dropdown.Label>
      <MenuSeparator />
      {link('/app', t('myWeddings'), CalendarHeart)}
      {user.hasStudio ? link('/studio/weddings', t('studio'), Store) : null}
      {link('/app/account', t('account'), UserRound)}
      <MenuSeparator />
      <MenuLabel>{common('language')}</MenuLabel>
      <MenuRadioGroup
        value={locale}
        onValueChange={change}
        options={LOCALES.map((value) => ({
          value,
          label: LOCALE_NAMES[value].name,
          lang: value,
        }))}
      />
      <MenuSeparator />
      <MenuItem icon={LogOut} onSelect={() => void signOut()}>
        {t('signOut')}
      </MenuItem>
    </Menu>
  );
}
