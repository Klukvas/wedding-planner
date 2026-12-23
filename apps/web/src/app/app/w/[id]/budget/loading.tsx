import { getTranslations } from 'next-intl/server';
import { Skeleton } from '@/components/ui/skeleton';

export default async function Loading() {
  const t = await getTranslations('common');
  return (
    <div role="status">
      <span className="sr-only">{t('loading')}</span>
      <Skeleton className="h-11 w-44" />
      <Skeleton className="mt-2 h-4 w-72 max-w-full" />
      <div className="mt-8 grid grid-cols-2 gap-px md:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-18" />
        ))}
      </div>
      <Skeleton className="mt-8 h-11 w-full md:w-80" />
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="mt-3 h-14 w-full" />
      ))}
    </div>
  );
}
