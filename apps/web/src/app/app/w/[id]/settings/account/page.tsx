import { AccountSettings } from '@/components/settings/account/account-settings';
import { ClientMessages } from '@/i18n/client-messages';
import { requireUser } from '@/lib/server/session';

export default async function WeddingAccountPage() {
  const me = await requireUser();
  return (
    <ClientMessages namespaces={['settings', 'privacy', 'access']}>
      <AccountSettings user={me.user} />
    </ClientMessages>
  );
}
