'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

/** The sidebar, page description and banners come from the server. */
export function useBillingLayout(
  initialPlan: string,
  plan: string,
  salesChanged: boolean,
  query: UseQueryResult,
) {
  const router = useRouter();
  const refreshedSales = useRef(false);
  const waitingForSales = salesChanged && (!query.isSuccess || !query.isFetchedAfterMount);
  useEffect(() => {
    if (waitingForSales || (salesChanged && refreshedSales.current)) return;
    refreshedSales.current = salesChanged;
    if (salesChanged || plan !== initialPlan) router.refresh();
  }, [initialPlan, plan, salesChanged, waitingForSales, router]);
}
