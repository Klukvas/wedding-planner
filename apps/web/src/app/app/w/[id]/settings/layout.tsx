import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { getFeatures } from '@wp/config/features';
import { SettingsTabs } from '@/components/settings/settings-tabs';
import { PageHeader } from '@/components/ui/page-header';
import { ClientMessages } from '@/i18n/client-messages';
import { SETTINGS_NAV, visibleEntries } from '@/lib/nav';
import { requireWedding } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('settings'))('title') };
}

export default async function SettingsLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const wedding = await requireWedding((await params).id);
  const t = await getTranslations('settings');
  const entries = visibleEntries(SETTINGS_NAV, {
    features: getFeatures(),
    access: wedding.access,
  });
  return (
    <ClientMessages namespaces={['settings']}>
      <PageHeader title={t('title')} className="mb-2" />
      <SettingsTabs base={`/app/w/${wedding.id}/settings`} entries={entries} />
      {children}
    </ClientMessages>
  );
}
