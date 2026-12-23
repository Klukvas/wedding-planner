import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ClientMessages } from '@/i18n/client-messages';
import { requireWedding } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav'))('invitation') };
}

export default async function InvitationLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const wedding = await requireWedding((await params).id);
  if (!wedding.access.invitation) notFound();
  return <ClientMessages namespaces={['invitation', 'site', 'ai']}>{children}</ClientMessages>;
}
