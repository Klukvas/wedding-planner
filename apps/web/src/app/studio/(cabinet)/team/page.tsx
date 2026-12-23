import type { StudioTeamDto } from '@wp/core/contracts/team';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requireStudio } from '@/components/studio/server';
import { TeamScreen } from '@/components/studio/team/team-screen';
import { apiGet } from '@/lib/server/api';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('team.title') };
}

export default async function TeamPage() {
  const { studio } = await requireStudio();
  return (
    <TeamScreen
      key={studio.id}
      studioId={studio.id}
      initial={await apiGet<StudioTeamDto>(`/studios/${studio.id}/team`)}
      owner={studio.role === 'owner'}
      writable={studio.subscriptionActive && !studio.readOnly}
    />
  );
}
