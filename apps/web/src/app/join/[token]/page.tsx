import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { JoinScreen } from '@/components/access/join/join-screen';
import { LanguageRow } from '@/components/shell/language-row';
import { Wordmark } from '@/components/ui/wordmark';
import { ClientMessages } from '@/i18n/client-messages';
import { AppProviders } from '@/lib/query/providers';
import { legalDocuments } from '@/lib/server/legal-documents';
import { sales } from '@/lib/server/sales';
import { currentUser } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getTranslations('access'))('join.pageTitle'),
    robots: { index: false, follow: false },
  };
}

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [me, { studioAccess }, documents] = await Promise.all([
    currentUser(),
    sales(),
    legalDocuments(),
  ]);
  const locale = (await getLocale()) as Locale;
  return (
    <ClientMessages namespaces={['access', 'auth']}>
      <div className="flex min-h-dvh flex-col px-4 md:px-10">
        <header className="flex h-16 items-center justify-between gap-4 md:h-20">
          <Link href={`/${locale}`} className="flex min-h-11 items-center rounded-m">
            <Wordmark name={getBrand().name} />
          </Link>
          <LanguageRow className="-mr-2" />
        </header>
        <main id="content" className="mx-auto w-full max-w-100 flex-1 pt-4 pb-12 md:pt-14">
          <AppProviders signedIn={Boolean(me)}>
            <JoinScreen
              token={token}
              documents={documents}
              linkState={studioAccess}
              account={
                me && {
                  name: me.user.name,
                  email: me.user.email,
                  verified: me.user.emailVerified,
                  studios: me.studios.map(({ id, name }) => ({ id, name })),
                }
              }
            />
          </AppProviders>
        </main>
      </div>
    </ClientMessages>
  );
}
