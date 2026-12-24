import type { SendBoardDto } from '@wp/core/contracts/delivery';
import type { ReminderBoardDto } from '@wp/core/contracts/reminders';
import { getTranslations } from 'next-intl/server';
import { SendScreen } from '@/components/send/send-screen';
import { NoAccess } from '@/components/wedding/no-access';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export default async function SendPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const wedding = await requireWedding((await params).id);
  const { invitation } = wedding.access;
  if (!invitation) {
    const t = await getTranslations('send');
    return <NoAccess title={t('title')} description={t('noAccess')} />;
  }
  const base = `/weddings/${wedding.id}`;
  const [board, reminders] = await Promise.all([
    apiGet<SendBoardDto>(`${base}/delivery?filter=all`),
    apiGet<ReminderBoardDto>(`${base}/reminders`),
  ]);
  return (
    <UntilReady>
      <SendScreen
        weddingId={wedding.id}
        timezone={wedding.timezone}
        locales={wedding.locales}
        canWrite={invitation.write && !wedding.archived}
        initialTab={(await searchParams).tab === 'remind' ? 'reminder' : 'invitation'}
        initialBoard={board}
        initialReminders={reminders}
      />
    </UntilReady>
  );
}
