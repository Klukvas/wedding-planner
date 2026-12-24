import { getTranslations } from 'next-intl/server';
import { Skeleton } from '@/components/ui/skeleton';

/** A page header and a few rows, the shape most cabinet pages have. */
export async function PageSkeleton() {
  const t = await getTranslations('common');
  return (
    <div role="status">
      <span className="sr-only">{t('loading')}</span>
      <Skeleton className="h-4 w-48" />
      <Skeleton className="mt-3 h-11 w-80 max-w-full" />
      <div className="mt-8 border-t border-line-strong">
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex h-16 items-center gap-4 border-b border-line">
            <Skeleton className="size-5 rounded-full" />
            <div className="grid flex-1 gap-2">
              <Skeleton className="h-3.5 w-52 max-w-full" />
              <Skeleton className="h-3 w-36" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
