import { getTranslations } from 'next-intl/server';
import { Skeleton } from '@/components/ui/skeleton';

export default async function Loading() {
  const t = await getTranslations('common');
  return (
    <div role="status">
      <span className="sr-only">{t('loading')}</span>
      <Skeleton className="h-11 w-44" />
      <Skeleton className="mt-2 h-4 w-72 max-w-full" />
      <Skeleton className="mt-8 h-11 w-full md:w-80" />
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="mt-4 flex gap-4">
          <Skeleton className="h-6 w-14" />
          <Skeleton className="h-12 flex-1" />
        </div>
      ))}
    </div>
  );
}
