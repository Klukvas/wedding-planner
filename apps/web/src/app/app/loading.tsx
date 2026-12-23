import { getTranslations } from 'next-intl/server';
import { Sprig } from '@/components/botanical/olive-branch';

// Not at the root on purpose: a loading screen above a page that may not exist sends 200 before
// notFound() can answer 404.
export default async function Loading() {
  const t = await getTranslations('common');
  return (
    <main role="status" className="flex min-h-dvh flex-col items-center justify-center gap-3">
      <Sprig className="w-28 motion-safe:animate-pulse" />
      <span className="text-small text-text-muted">{t('loading')}</span>
    </main>
  );
}
