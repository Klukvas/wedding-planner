import { getTranslations } from 'next-intl/server';
import { StatusSheet } from '@/components/landing/status-sheet';
import { ButtonLink } from '@/components/ui/button';

/**
 * A wedding answers "not found" to whoever has lost access to it, and the person still has
 * the link or an open tab. "No such page" would tell them nothing.
 */
export default async function WeddingNotFound() {
  const t = await getTranslations('studio.noAccess');
  return (
    <StatusSheet title={t('title')} body={t('body')}>
      <ButtonLink href="/app" variant="primary">
        {t('action')}
      </ButtonLink>
    </StatusSheet>
  );
}
