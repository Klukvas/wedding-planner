import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HallsScreen } from '@/components/studio/halls/halls-screen';
import { loadHalls, requireStudio } from '@/components/studio/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('halls.title') };
}

export default async function HallsPage() {
  const { studio } = await requireStudio();
  return (
    <HallsScreen
      studioId={studio.id}
      halls={await loadHalls(studio.id)}
      included={studio.plan?.hallTemplates ?? false}
      writable={studio.subscriptionActive && !studio.readOnly}
    />
  );
}
