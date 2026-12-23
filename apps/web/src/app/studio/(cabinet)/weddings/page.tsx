import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Dashboard } from '@/components/studio/dashboard/dashboard';
import {
  listPath,
  parseFilters,
  type Listing,
  type Params,
} from '@/components/studio/dashboard/model';
import { loadHalls, requireStudio } from '@/components/studio/server';
import { apiGet } from '@/lib/server/api';
import { UntilReady } from '@/components/ui/until-ready';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('dashboard.title') };
}

export default async function StudioWeddingsPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  const { studio, held } = await requireStudio();
  const filters = parseFilters(await searchParams);
  const [listing, halls] = await Promise.all([
    apiGet<Listing>(listPath(studio.id, filters)),
    loadHalls(studio.id, 2),
  ]);
  const limit = studio.plan?.maxActiveWeddings ?? null;
  return (
    <UntilReady>
      <Dashboard
        key={studio.id}
        studioId={studio.id}
        active={studio.subscriptionActive && !studio.readOnly}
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
        initialFilters={filters}
        initial={listing}
        halls={halls}
      />
    </UntilReady>
  );
}
