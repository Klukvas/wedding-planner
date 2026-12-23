import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { BrandMark } from '@/components/access/brand-mark';
import { BrandTheme } from '@/components/access/brand-theme';
import { subdomainBrand } from '@/components/access/subdomain-brand';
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
  const brand = await subdomainBrand();
  if (!brand) return <LoginForm next={next} />;
  return (
    <BrandTheme accent={brand.accentColor}>
      <BrandMark brand={brand} className="mb-6" />
      <LoginForm next={next} />
    </BrandTheme>
  );
}
