import 'server-only';
import type { HallDto, HallSummaryDto } from '@wp/core/contracts/halls';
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
  return { me, studio };
});

/** The list carries no shapes, so thumbnails read each template. */
export async function loadHalls(studioId: string, limit?: number): Promise<HallDto[]> {
  const base = `/studios/${studioId}/halls`;
  const { halls } = await apiGet<{ halls: HallSummaryDto[] }>(base);
  return Promise.all(halls.slice(0, limit).map((hall) => apiGet<HallDto>(`${base}/${hall.id}`)));
}
