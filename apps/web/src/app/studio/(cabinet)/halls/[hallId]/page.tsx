import type { HallDto } from '@wp/core/contracts/halls';
import { notFound } from 'next/navigation';
import { HallEditor } from '@/components/studio/halls/editor-mount';
import { requireStudio } from '@/components/studio/server';
import { ApiError, apiGet } from '@/lib/server/api';

export default async function HallEditorPage({ params }: { params: Promise<{ hallId: string }> }) {
  const { hallId } = await params;
  const { studio } = await requireStudio();
  if (!HallEditor) notFound();
  const hall = await apiGet<HallDto>(
    `/studios/${studio.id}/halls/${encodeURIComponent(hallId)}`,
  ).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  });
  return <HallEditor studioId={studio.id} hall={hall} />;
}
