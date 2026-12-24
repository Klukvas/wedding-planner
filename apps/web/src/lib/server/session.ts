import 'server-only';
import type { MeResponse } from '@wp/core/contracts/auth';
import type { WeddingDto, WeddingSummaryDto } from '@wp/core/contracts/wedding';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { PATH_HEADER } from '../security/headers';
import { ApiError, apiGet, getMe } from './api';

// Cached for one request, so layouts and pages can each ask without a second call.
export const currentUser = cache(getMe);

export async function requireUser(): Promise<MeResponse> {
  const me = await currentUser();
  if (me) return me;
  const path = (await headers()).get(PATH_HEADER);
  redirect(path ? `/login?next=${encodeURIComponent(path)}` : '/login');
}

export const listWeddings = cache(async (): Promise<WeddingSummaryDto[]> => {
  const reply = await apiGet<{ weddings: WeddingSummaryDto[] }>('/weddings');
  return reply.weddings;
});

/** A wedding the person cannot see and one that does not exist look the same. */
export const requireWedding = cache(async (id: string): Promise<WeddingDto> => {
  try {
    return await apiGet<WeddingDto>(`/weddings/${encodeURIComponent(id)}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }
});
