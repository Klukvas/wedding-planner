import { getBrand } from '@wp/config/brand';
import { Plus } from 'lucide-react';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Sprig } from '@/components/botanical/olive-branch';
import { AccountDeletionBanner } from '@/components/privacy/banners';
import { SimpleShell } from '@/components/shell/simple-shell';
import { ButtonLink } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { WeddingList } from '@/components/weddings/wedding-list';
import { listWeddings, requireUser } from '@/lib/server/session';
import { shellUser } from '@/lib/server/shell-user';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('overview'))('list.title') };
}

/** Sends people where their work is: the studio, their one wedding, or the list. */
export default async function AppHome() {
  const me = await requireUser();
  const weddings = await listWeddings();
  const own = weddings.filter((wedding) => wedding.role !== 'studio');
  if (me.studios.length > 0 && own.length === 0) redirect('/studio/weddings');
  if (me.studios.length === 0 && weddings.length === 1) {
    redirect(`/app/w/${weddings[0]!.id}/overview`);
  }
  const t = await getTranslations('overview.list');
  const create = (
    <ButtonLink href="/app/new" variant="primary" icon={Plus}>
      {t('create')}
    </ButtonLink>
  );
  return (
    <SimpleShell brandName={getBrand().name} user={shellUser(me)}>
      <AccountDeletionBanner />
      {weddings.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          description={t('emptyBody')}
          action={create}
          ornament={<Sprig />}
          level={1}
          className="mx-auto pt-12"
        />
      ) : (
        <>
          <PageHeader title={t('title')} />
          <WeddingList weddings={weddings} />
        </>
      )}
    </SimpleShell>
  );
}
