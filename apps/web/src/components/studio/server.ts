import 'server-only';
import type { StudioBillingDto } from '@wp/core/contracts/billing';
import type { HallDto } from '@wp/core/contracts/halls';
import type { StudioDto } from '@wp/core/contracts/studio';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { apiGet } from '@/lib/server/api';
import { requireUser } from '@/lib/server/session';
import { STUDIO_COOKIE } from './studio-cookie';

/** The studio whose cabinet is open: the last one picked, else the first. */
export const requireStudio = cache(async () => {
  const me = await requireUser();
  const chosen = (await cookies()).get(STUDIO_COOKIE)?.value;
  const membership = me.studios.find((studio) => studio.id === chosen) ?? me.studios[0];
  if (!membership) redirect('/studio/start');
  const studio = await apiGet<StudioDto>(`/studios/${membership.id}`);
  // Without a running plan, money that arrived and waits to be checked must not read as
  // "subscribe". Only the owner is told about payments.
  const held =
    !studio.subscriptionActive &&
    studio.role === 'owner' &&
    (await apiGet<StudioBillingDto>(`/studios/${studio.id}/billing`).then(
      (billing) => billing.heldPayment !== null,
      () => false,
    ));
  return { me, studio, held };
});

/** With their shapes, for the thumbnails. */
export async function loadHalls(studioId: string, limit?: number): Promise<HallDto[]> {
  const query = limit ? `elements=true&limit=${limit}` : 'elements=true';
  const { halls } = await apiGet<{ halls: HallDto[] }>(`/studios/${studioId}/halls?${query}`);
  return halls;
}
