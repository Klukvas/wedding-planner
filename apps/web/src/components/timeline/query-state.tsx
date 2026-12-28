import { skipToken, useQuery } from '@tanstack/react-query';
import type { ExportListDto } from '@wp/core/contracts/print';
import type { TimelineDto } from '@wp/core/contracts/timeline';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ui/inline-error';
import { Skeleton } from '@/components/ui/skeleton';
import { dayPlanReader, planExportsKey, revisionKey, type Share } from '@/lib/query/day-plan';
import { useErrorText } from '@/lib/query/use-error-text';
import { useContacts } from './contact-queries';

export function QueryError({
  query,
}: {
  query: { error: unknown; refetch: () => Promise<unknown> };
}) {
  const common = useTranslations('common');
  const errorText = useErrorText();
  return (
    <InlineError
      action={
        <Button size="sm" onClick={() => void query.refetch()}>
          {common('retry')}
        </Button>
      }
    >
      {errorText(query.error)}
    </InlineError>
  );
}

export function LoadingRows() {
  const t = useTranslations('common');
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShow(true), 180);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{t('loading')}</span>
      {[0, 1, 2].map((n) => (
        <div
          key={n}
          className={`${show ? '' : 'invisible'} flex items-center justify-between gap-4 border-b border-line py-4`}
        >
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
          <Skeleton className="h-10 w-24" />
        </div>
      ))}
    </div>
  );
}

export function useDayPlanRevision(weddingId: string) {
  return useQuery<number>({ queryKey: revisionKey(weddingId), queryFn: skipToken, initialData: 0 })
    .data;
}

export function useShares(weddingId: string) {
  return useQuery({
    queryKey: ['timeline-shares', weddingId],
    queryFn: dayPlanReader<Share[]>(`/weddings/${weddingId}/timeline/shares`),
    refetchOnMount: 'always',
  });
}

export function useScheduleQueries(weddingId: string, canPrint: boolean) {
  const contacts = useContacts(weddingId);
  const links = useShares(weddingId);
  const query = useQuery({
    queryKey: ['timeline', weddingId],
    refetchOnMount: 'always',
    queryFn: dayPlanReader<TimelineDto>(`/weddings/${weddingId}/timeline`),
  });
  const print = useQuery({
    queryKey: planExportsKey(weddingId),
    queryFn: dayPlanReader<ExportListDto>(`/weddings/${weddingId}/exports`),
    enabled: canPrint,
  });
  return { contacts, links, query, print };
}
