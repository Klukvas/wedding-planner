import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { WeddingList } from '@/components/weddings/wedding-list';
import { listWeddings } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('weddings.title') };
}

export default async function StudioWeddingsPage() {
  const t = await getTranslations('studio.weddings');
  const weddings = (await listWeddings()).filter((wedding) => wedding.role === 'studio');
  return (
    <>
      <PageHeader title={t('title')} />
      {weddings.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          description={t('emptyBody')}
          className="border-t border-line-strong"
        />
      ) : (
        <WeddingList weddings={weddings} showRole={false} />
      )}
    </>
  );
}
