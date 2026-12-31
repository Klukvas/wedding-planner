import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { RegisterForm } from '@/components/auth/register-form';
import { legalDocuments } from '@/lib/server/legal-documents';
// Relative: the tests of this page load it without the app's path alias.
import { START_PATH } from '../../../lib/start-wedding';
import { sales } from '@/lib/server/sales';
import { currentUser } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('auth'))('register.submit') };
}

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ role?: string; new?: string }>;
}) {
  // From the home page card: the new wedding opens next. Only a flag; the target is fixed.
  const fresh = (await searchParams).new === '1';
  if (await currentUser().catch(() => null)) redirect(fresh ? START_PATH : '/app');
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
      fresh={fresh}
    />
  );
}
