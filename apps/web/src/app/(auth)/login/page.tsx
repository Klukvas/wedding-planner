import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LoginForm } from '@/components/auth/login-form';
import { safeNext } from '@/lib/safe-next';
import { currentUser } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('auth'))('login.submit') };
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const next = safeNext((await searchParams).next);
  // With the API away the form still shows and reports it on submit.
  if (await currentUser().catch(() => null)) redirect(next ?? '/app');
  return <LoginForm next={next} />;
}
