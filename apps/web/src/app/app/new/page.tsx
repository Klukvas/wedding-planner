import { getBrand } from '@wp/config/brand';
import { X } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Sprig } from '@/components/botanical/sprig';
import { ButtonLink } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Wordmark } from '@/components/ui/wordmark';
import { ForgetStart } from '@/components/wedding/wizard/forget-start';
import { WeddingWizard } from '@/components/wedding/wizard/wizard';
import { ClientMessages } from '@/i18n/client-messages';
import { listWeddings, requireUser } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('wedding'))('wizard.pageTitle') };
}

export default async function NewWeddingPage() {
  const me = await requireUser();
  const t = await getTranslations('wedding.wizard');
  // One active wedding per couple: say so before five questions, not after them.
  const current = (await listWeddings()).find((w) => w.role === 'couple' && !w.archived);

  return (
    <>
      <header className="flex h-14 items-center justify-between border-b border-line px-4 md:h-16 md:px-10">
        <Wordmark name={getBrand().name} />
        <Link
          href="/app"
          aria-label={t('close')}
          className="-mr-2 flex size-11 items-center justify-center rounded-m text-text-secondary hover:bg-surface-sunken"
        >
          <X size={20} aria-hidden="true" />
        </Link>
      </header>
      <main id="content">
        {current ? <ForgetStart /> : null}
        {current ? (
          <EmptyState
            level={1}
            ornament={<Sprig />}
            title={t('existing.title')}
            description={t('existing.body')}
            action={
              <ButtonLink href={`/app/w/${current.id}/overview`} variant="primary">
                {t('existing.open')}
              </ButtonLink>
            }
            className="mx-auto px-4 pt-16"
          />
        ) : (
          <ClientMessages namespaces={['wedding', 'events']}>
            <WeddingWizard userId={me.user.id} />
          </ClientMessages>
        )}
      </main>
    </>
  );
}
