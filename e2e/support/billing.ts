import type { Api } from './api.js';

// REPLACE WITH THE BILLING SCREENS AFTER THE MERGE. The screens are being built on another
// branch; until then both purchases go through the API and the fake provider. Specs buy only
// through these two functions.

async function pay(api: Api, url: string) {
  const checkoutId = url.split('/').pop();
  await api('POST', `/billing/fake/checkouts/${checkoutId}/complete`);
}

export async function buyCoupleFull(api: Api, weddingId: string) {
  const { url } = await api('POST', `/weddings/${weddingId}/billing/checkout`, {});
  await pay(api, url);
}

export async function subscribeStudio(
  api: Api,
  studioId: string,
  planKey: 'studio_start' | 'studio_pro' | 'studio_brand',
) {
  const { url } = await api('POST', `/studios/${studioId}/billing/checkout`, {
    planKey,
    interval: 'month',
  });
  await pay(api, url);
}
