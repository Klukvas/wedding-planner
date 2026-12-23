import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { StatusSheet } from '@/components/landing/status-sheet';
import { ButtonLink } from '@/components/ui/button';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('common'))('notFoundTitle') };
}

export default async function NotFound() {
  const t = await getTranslations('common');
  return (
    <StatusSheet title={t('notFoundTitle')} body={t('notFoundBody')}>
      <ButtonLink href="/" variant="primary">
        {t('home')}
      </ButtonLink>
    </StatusSheet>
  );
}
