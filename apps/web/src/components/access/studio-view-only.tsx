import type { StudioDto } from '@wp/core/contracts/studio';
import { getTranslations } from 'next-intl/server';
import { Notice } from '@/components/ui/inline-error';
import { sales } from '@/lib/server/sales';
import { apiGet } from '@/lib/server/api';

/** Why the organiser cannot change this wedding, in the words of whoever can put it right. */
export async function StudioViewOnly({ studioId }: { studioId: string | undefined }) {
  const t = await getTranslations('access.studioViewOnly');
  // The general sentence stands when the studio cannot be read.
  const studio = studioId
    ? await apiGet<StudioDto>(`/studios/${studioId}`).catch(() => null)
    : null;
  const reason = !studio
    ? 'other'
    : !studio.subscriptionActive
      ? 'lapsed'
      : studio.readOnly
        ? 'seat'
        : 'limit';
  return (
    <Notice role="status" className="mb-6">
      {t(reason === 'seat' && !(await sales()).salesEnabled ? 'seatClosed' : reason)}
    </Notice>
  );
}
