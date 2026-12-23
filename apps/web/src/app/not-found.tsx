import { getTranslations } from 'next-intl/server';
import { StatusPage } from '@/components/status/status-page';
import { ButtonLink } from '@/components/ui/button';

export default async function NotFound() {
  const t = await getTranslations('common');
  return (
    <StatusPage title={t('notFoundTitle')} body={t('notFoundBody')}>
      <ButtonLink href="/" variant="primary">
        {t('home')}
      </ButtonLink>
    </StatusPage>
  );
}
