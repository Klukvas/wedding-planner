import { getBrand } from '@wp/config/brand';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { SimpleShell } from '@/components/shell/simple-shell';
import { StartForm } from '@/components/studio/start-form';
import { requireUser } from '@/lib/server/session';
import { shellUser } from '@/lib/server/shell-user';
import { UntilReady } from '@/components/ui/until-ready';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('start.title') };
}

/** Where an organiser lands until the account has a studio. */
export default async function StudioStartPage() {
  const me = await requireUser();
  if (me.studios.length > 0) redirect('/studio/weddings');
  const t = await getTranslations('studio.start');
  return (
    <SimpleShell brandName={getBrand().name} user={shellUser(me)}>
      <div className="mx-auto max-w-md pt-4 md:pt-10">
        <h1 className="font-display text-display-l">{t('title')}</h1>
        <p className="mt-2 mb-6 text-body-touch text-text-secondary">{t('lead')}</p>
        <UntilReady>
          <StartForm />
        </UntilReady>
      </div>
    </SimpleShell>
  );
}
