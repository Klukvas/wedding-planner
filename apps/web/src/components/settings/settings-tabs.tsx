'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { NavTabs } from '@/components/ui/tabs';
import type { SettingsEntry } from '@/lib/nav';

export function SettingsTabs({
  base,
  entries,
}: {
  base: string;
  entries: readonly SettingsEntry[];
}) {
  const t = useTranslations('settings');
  const pathname = usePathname();
  return (
    <NavTabs
      label={t('sections')}
      className="mb-6"
      items={entries.map((entry) => {
        const href = `${base}/${entry.path}`;
        return { href, label: t(`${entry.key}.tab`), current: pathname.startsWith(href) };
      })}
    />
  );
}
