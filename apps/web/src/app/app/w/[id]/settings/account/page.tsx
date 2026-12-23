import { AccountSettings } from '@/components/settings/account/account-settings';
import { requireUser } from '@/lib/server/session';

export default async function WeddingAccountPage() {
  const me = await requireUser();
  return <AccountSettings user={me.user} />;
}
