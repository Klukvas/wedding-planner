import { redirect } from 'next/navigation';

export default async function WeddingIndex({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/app/w/${(await params).id}/overview`);
}
