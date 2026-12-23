'use client';

import { useRouter } from 'next/navigation';
import { useLiveFeed } from '@/lib/query/live';

/** The home page is rendered on the server, so a new reply asks for it again. */
export function LiveRefresh({ weddingId }: { weddingId: string }) {
  const router = useRouter();
  useLiveFeed(weddingId, () => router.refresh());
  return null;
}
