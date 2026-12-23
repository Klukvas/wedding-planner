import { getBrand } from '@wp/config/brand';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Sprig } from '@/components/botanical/olive-branch';
import { SimpleShell } from '@/components/shell/simple-shell';
import { ButtonLink } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { requireUser } from '@/lib/server/session';
import { shellUser } from '@/lib/server/shell-user';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('overview'))('newWedding.title') };
}

/** The wedding wizard takes this route over. */
export default async function NewWeddingPage() {
  const me = await requireUser();
  const t = await getTranslations('overview.newWedding');
  return (
    <SimpleShell brandName={getBrand().name} user={shellUser(me)}>
      <EmptyState
        title={t('title')}
        description={t('body')}
        action={<ButtonLink href="/app">{t('back')}</ButtonLink>}
        ornament={<Sprig />}
        level={1}
        className="mx-auto pt-12"
      />
    </SimpleShell>
  );
}
