import { getBrand } from '@wp/config/brand';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AccountSettings } from '@/components/settings/account/account-settings';
import { SimpleShell } from '@/components/shell/simple-shell';
import { PageHeader } from '@/components/ui/page-header';
import { ClientMessages } from '@/i18n/client-messages';
import { requireUser } from '@/lib/server/session';
import { shellUser } from '@/lib/server/shell-user';
import { UntilReady } from '@/components/ui/until-ready';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('settings'))('account.tab') };
}

export default async function AccountPage() {
  const me = await requireUser();
  const t = await getTranslations('settings');
  return (
    <ClientMessages namespaces={['settings', 'privacy', 'access']}>
      <SimpleShell brandName={getBrand().name} user={shellUser(me)}>
        <PageHeader title={t('account.tab')} rule />
        <UntilReady>
          <AccountSettings user={me.user} />
        </UntilReady>
      </SimpleShell>
    </ClientMessages>
  );
}
