import type { FeedDto } from '@wp/core/contracts/rsvp';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { FeedScreen } from '@/components/feed/feed-screen';
import { NoAccess } from '@/components/wedding/no-access';
import { PageHeader } from '@/components/ui/page-header';
import { ClientMessages } from '@/i18n/client-messages';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('feed'))('title') };
}

export default async function ChangesPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  const t = await getTranslations('feed');
  if (!wedding.access.guests) {
    return <NoAccess title={t('title')} description={t('noAccess')} />;
  }
  const initial = await apiGet<FeedDto>(`/weddings/${wedding.id}/feed?limit=30`);
  return (
    <ClientMessages namespaces={['feed', 'guests', 'events']}>
      <Link
        href={`/app/w/${wedding.id}/overview`}
        className="mb-2 inline-flex min-h-11 items-center text-small text-text-muted underline decoration-line-strong underline-offset-4"
      >
        {t('back')}
      </Link>
      <PageHeader title={t('title')} description={t('description')} />
      <UntilReady>
        <FeedScreen weddingId={wedding.id} timezone={wedding.timezone} initial={initial} />
      </UntilReady>
    </ClientMessages>
  );
}
