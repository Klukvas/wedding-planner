import { redirect } from 'next/navigation';

export default async function SettingsIndex({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/app/w/${(await params).id}/settings/account`);
}
