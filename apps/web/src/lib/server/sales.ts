import 'server-only';
import type { PricingDto } from '@wp/core/contracts/billing';
import { cache } from 'react';
import { soldPlans } from '@/components/landing/sold';
import { readReply } from '../api/error';
import { apiRequest } from './api';

// A stalled price lookup must not keep the rest of the page from opening.
export const sales = cache(async () => {
  try {
    const response = await apiRequest('/billing/prices', { signal: AbortSignal.timeout(5000) });
    return soldPlans(await readReply<PricingDto>(response));
  } catch {
    return soldPlans(null);
  }
});
