import { getBrand } from '@wp/config/brand';
import { DEFAULT_LOCALE } from '@wp/config/locales';
import type { UnsubscribeDto } from '@wp/core/contracts/notifications';
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import { cache } from 'react';
import { UnsubscribeCard } from '@/components/send/unsubscribe-card';
import { StatusPage } from '@/components/status/status-page';
import { ButtonLink } from '@/components/ui/button';
import { apiGet, ApiError } from '@/lib/server/api';

// Asked once for the title and the page: refused tokens count against a limit.
const read = cache((token: string) =>
  apiGet<UnsubscribeDto>(`/public/unsubscribe/${encodeURIComponent(token)}`),
);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // The language of the letters; a dead address falls back to the browser's.
  const fallback = await getLocale();
  const locale = await read((await params).token).then(
    (state) => state.locale,
    () => fallback,
  );
  const t = await getTranslations({ locale, namespace: 'send.unsubscribe' });
  return { title: t('tab'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

interface Props {
  params: Promise<{ token: string }>;
}

/** Reached from a mail, without signing in; the signed address is the whole permission. */
export default async function UnsubscribePage({ params }: Props) {
  const { token } = await params;
  const brandName = getBrand().name;
  let state: UnsubscribeDto;
  try {
    state = await read(token);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500) throw error;
    const t = await getTranslations('send.unsubscribe');
    const limited = error.code === 'rate_limited';
    return (
      <StatusPage
        title={t(limited ? 'limited.title' : 'invalid.title')}
        body={t(limited ? 'limited.body' : 'invalid.body')}
        note={brandName}
      >
        <ButtonLink href="/">{t('home')}</ButtonLink>
      </StatusPage>
    );
  }
  // The language of the letters, not of this browser.
  const locale = state.locale ?? DEFAULT_LOCALE;
  const all = await getMessages({ locale });
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={{ errors: all.errors, common: all.common, send: all.send }}
    >
      <div lang={locale}>
        <UnsubscribeCard token={token} initial={state} brandName={brandName} />
      </div>
    </NextIntlClientProvider>
  );
}
