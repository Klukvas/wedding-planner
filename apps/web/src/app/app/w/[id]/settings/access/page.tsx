import type { WeddingTeamDto } from '@wp/core/contracts/team';
import { HELPER_SECTIONS } from '@wp/core/policy';
import { AccessScreen } from '@/components/access/access-screen';
import { HelperAccess } from '@/components/access/helper-access';
import { ClientMessages } from '@/i18n/client-messages';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export default async function AccessSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  if (!wedding.access.team) {
    return (
      <ClientMessages namespaces={['settings', 'access']}>
        <HelperAccess
          weddingId={wedding.id}
          sections={HELPER_SECTIONS.filter((section) => wedding.access[section])}
        />
      </ClientMessages>
    );
  }
  const team = await apiGet<WeddingTeamDto>(`/weddings/${wedding.id}/team`);
  return (
    <ClientMessages namespaces={['settings', 'access']}>
      <UntilReady>
        <AccessScreen
          weddingId={wedding.id}
          initialTeam={team}
          asStudio={wedding.role === 'studio'}
          archived={wedding.archived}
          timezone={wedding.timezone}
        />
      </UntilReady>
    </ClientMessages>
  );
}
