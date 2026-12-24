import type { StudioTeamDto } from '@wp/core/contracts/team';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requireStudio } from '@/components/studio/server';
import { TeamScreen } from '@/components/studio/team/team-screen';
import { TextLink } from '@/components/ui/button';
import { apiGet } from '@/lib/server/api';
import { UntilReady } from '@/components/ui/until-ready';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('team.title') };
}

export default async function TeamPage() {
  const { studio, held } = await requireStudio();
  const data = await getTranslations('privacy.studio');
  return (
    <>
      <UntilReady>
        <TeamScreen
          key={studio.id}
          studioId={studio.id}
          initial={await apiGet<StudioTeamDto>(`/studios/${studio.id}/team`)}
          owner={studio.role === 'owner'}
          writable={studio.subscriptionActive && !studio.readOnly}
          held={held}
        />
      </UntilReady>
      {studio.role === 'owner' ? (
        <section className="mt-10 max-w-2xl border-t border-line pt-6">
          <h2 className="font-display text-display-s">{data('title')}</h2>
          <p className="mt-2 text-text-secondary">{data('body')}</p>
          <TextLink href="/app/account">{data('link')}</TextLink>
        </section>
      ) : null}
    </>
  );
}
