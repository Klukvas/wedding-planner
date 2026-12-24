import { getFeatures } from '@wp/config/features';
import { redirect } from 'next/navigation';
import { SETTINGS_NAV, visibleEntries } from '@/lib/nav';
import { requireWedding } from '@/lib/server/session';

export default async function SettingsIndex({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  const [first] = visibleEntries(SETTINGS_NAV, {
    features: getFeatures(),
    access: wedding.access,
  });
  redirect(`/app/w/${wedding.id}/settings/${first?.path ?? 'account'}`);
}
