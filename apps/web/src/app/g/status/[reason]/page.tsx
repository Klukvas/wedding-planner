import { notFound } from 'next/navigation';
import { StatusView, type StatusReason } from '@/components/invitation/status-view';

const REASONS: readonly StatusReason[] = ['revoked', 'unknown', 'busy', 'closed', 'unavailable'];

export default async function GuestStatusPage({ params }: { params: Promise<{ reason: string }> }) {
  const { reason } = await params;
  const known = REASONS.find((entry) => entry === reason);
  if (!known) notFound();
  return <StatusView reason={known} />;
}
