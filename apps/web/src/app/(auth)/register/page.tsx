import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { RegisterForm } from '@/components/auth/register-form';
import { legalDocuments } from '@/lib/server/legal-documents';
import { sales } from '@/lib/server/sales';
import { currentUser } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('auth'))('register.submit') };
}

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ role?: string }>;
}) {
  if (await currentUser().catch(() => null)) redirect('/app');
  const [{ role }, { studioAccess }, documents] = await Promise.all([
    searchParams,
    sales(),
    legalDocuments(),
  ]);
  return (
    <RegisterForm
      key={role}
      documents={documents}
      availability={studioAccess}
      initialRole={role === 'organiser' ? 'organiser' : 'couple'}
    />
  );
}
