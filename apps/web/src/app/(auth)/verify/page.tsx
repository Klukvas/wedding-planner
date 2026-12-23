import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VerifyPanel } from '@/components/auth/verify-panel';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('auth'))('verify.title') };
}

export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  return <VerifyPanel token={(await searchParams).token ?? null} />;
}
