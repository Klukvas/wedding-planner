import type { PricingDto } from '@wp/core/contracts/billing';
import { api } from '@/lib/api/client';

// An organiser may submit an old tab after sales have closed. Check before creating the account.
export async function registrationOpen() {
  const pricing = await api<PricingDto>('/billing/prices', { signal: AbortSignal.timeout(5000) });
  return pricing.salesEnabled === true;
}
