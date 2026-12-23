import type { HallDto } from '@wp/core/contracts/halls';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { HallEditor } from '@/components/studio/halls/hall-editor';
import { requireStudio } from '@/components/studio/server';
import { ClientMessages } from '@/i18n/client-messages';
import { ApiError, apiGet } from '@/lib/server/api';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function HallEditorPage({ params }: { params: Promise<{ hallId: string }> }) {
  const { hallId } = await params;
  const { studio } = await requireStudio();
  // Only for the 404: the editor reads the hall again in the browser.
  await apiGet<HallDto>(`/studios/${studio.id}/halls/${encodeURIComponent(hallId)}`).catch(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 404) notFound();
      throw error;
    },
  );
  return (
    <ClientMessages namespaces={['seating', 'studio']}>
      <HallEditor
        studioId={studio.id}
        hallId={hallId}
        canWrite={
          studio.subscriptionActive && !studio.readOnly && (studio.plan?.hallTemplates ?? false)
        }
      />
    </ClientMessages>
  );
}
