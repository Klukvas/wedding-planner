import { getTranslations } from 'next-intl/server';
import { Skeleton } from '@/components/ui/skeleton';

export default async function Loading() {
  const t = await getTranslations('common');
  return (
    <div role="status">
      <span className="sr-only">{t('loading')}</span>
      <Skeleton className="h-11 w-44" />
      <Skeleton className="mt-2 h-4 w-72 max-w-full" />
      <Skeleton className="mt-8 h-11 w-full md:h-10 md:w-75" />
      <div className="mt-3 border border-line bg-surface">
        {Array.from({ length: 9 }, (_, row) => (
          <div
            key={row}
            className="flex h-14 items-center gap-4 border-t border-line px-3 first:border-t-0 md:h-9"
          >
            <Skeleton className="size-4" />
            <Skeleton className="h-3 w-44" />
            <Skeleton className="ml-auto h-3 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}
