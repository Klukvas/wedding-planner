import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NewWeddingForm } from '@/components/studio/new-wedding-form';
import { loadHalls, requireStudio } from '@/components/studio/server';
import { UntilReady } from '@/components/ui/until-ready';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('newWedding.title') };
}

export default async function NewStudioWeddingPage() {
  const { studio, held } = await requireStudio();
  const limit = studio.plan?.maxActiveWeddings ?? null;
  return (
    <UntilReady>
      <NewWeddingForm
        studioId={studio.id}
        halls={studio.plan?.hallTemplates ? await loadHalls(studio.id) : []}
        quota={limit === null ? null : { used: studio.usage.activeWeddings, limit }}
        blocked={
          !studio.subscriptionActive
            ? held
              ? 'held'
              : 'lapsed'
            : studio.readOnly
              ? 'seat'
              : limit !== null && studio.usage.activeWeddings >= limit
                ? 'limit'
                : null
        }
      />
    </UntilReady>
  );
}
