import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import { ChevronDown } from 'lucide-react';
import { headers } from 'next/headers';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ButtonLink } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { Wordmark } from '@/components/ui/wordmark';
import { LOCALE_NAMES } from '@/lib/locales';
import { COUNTER_HEADER, metrilarkKey } from '@/lib/metrilark/config';
import { Counter } from './counter';
import css from './landing.module.css';
import { LanguageLinks } from './language-links';
import { pagePath, PUBLIC_PAGES, type PublicPage } from './site';

const navLink =
  'inline-flex min-h-11 min-w-11 items-center rounded-xs text-small text-text-secondary underline-offset-6 hover:text-nav hover:underline aria-[current=page]:text-nav aria-[current=page]:underline';

/** Header, content and footer shared by the public marketing pages. */
export async function PageShell({
  locale,
  page,
  children,
}: {
  locale: Locale;
  page: PublicPage;
  children: ReactNode;
}) {
  const [t, common, requestHeaders] = await Promise.all([
    getTranslations({ locale, namespace: 'landing' }),
    getTranslations({ locale, namespace: 'common' }),
    headers(),
  ]);
  const brand = getBrand();
  // Only the proxy sets this header, and only after it opened the page's policy for the counter.
  const counterKey = requestHeaders.get(COUNTER_HEADER) === '1' ? metrilarkKey() : undefined;
  const home = pagePath(locale, 'home');
  const links = [
    { key: 'couples', href: `${home}#couples` },
    { key: 'studios', href: pagePath(locale, 'studios') },
    { key: 'pricing', href: pagePath(locale, 'pricing') },
  ] as const;
  const nav = (label: string, className: string) => (
    <nav aria-label={label} className={className}>
      {links.map(({ key, href }) => (
        <Link
          key={key}
          href={href}
          aria-current={key === page ? 'page' : undefined}
          className={navLink}
        >
          {t(`nav.${key}`)}
        </Link>
      ))}
    </nav>
  );
  const languages = { current: locale, path: PUBLIC_PAGES[page], label: common('language') };

  return (
    <div className="palette-public flex min-h-dvh flex-col">
      {counterKey ? <Counter projectKey={counterKey} /> : null}
      <a
        href="#content"
        className="sr-only z-20 rounded-m bg-action px-4 py-3 text-text-on-ink focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        {common('skipToContent')}
      </a>
      {/* The home and studios pages open on the hero tone, which carries on into the header. */}
      <header className={page === 'pricing' ? 'border-b border-line' : 'tone-hero'}>
        <div className={cx(css.wrap, 'flex min-h-16 items-center justify-between gap-3')}>
          <Link href={home} className="inline-flex min-h-11 items-center rounded-xs">
            <Wordmark name={brand.name} />
          </Link>
          {nav(t('nav.label'), 'hidden gap-8 md:flex')}
          <div className="flex items-center gap-2">
            <div className="hidden md:block">
              <LanguageLinks {...languages} />
            </div>
            <details className="relative md:hidden">
              <summary className="flex h-11 min-w-11 list-none items-center justify-center gap-1 rounded-m text-small text-text-secondary [&::-webkit-details-marker]:hidden">
                <span className="sr-only">{common('language')}: </span>
                {LOCALE_NAMES[locale].short}
                <ChevronDown size={14} aria-hidden="true" />
              </summary>
              <div className="absolute top-full right-0 z-10 mt-1 w-40 rounded-l border border-line-strong bg-surface p-1 shadow-lift">
                <LanguageLinks {...languages} stacked />
              </div>
            </details>
            <ButtonLink href="/login" size="md">
              {t('signIn')}
            </ButtonLink>
          </div>
        </div>
        {nav(
          t('nav.label'),
          cx(css.wrap, 'flex justify-between gap-3 border-t border-line md:hidden'),
        )}
      </header>

      <main id="content" className="flex-1">
        {children}
      </main>

      <footer className="tone-dark border-t border-line">
        <div className={cx(css.wrap, 'grid gap-6 py-10 md:grid-cols-[1fr_auto] md:items-start')}>
          <div>
            <Wordmark name={brand.name} />
            <p className="mt-2 max-w-sm text-small text-text-muted">{brand.tagline[locale]}</p>
            <p className="mt-2">
              <a href={`mailto:${brand.supportEmail}`} className={navLink}>
                {t('footer.contact')}
              </a>
            </p>
          </div>
          <div className="md:justify-self-end">
            <nav aria-label={t('nav.footer')} className="flex flex-wrap gap-x-6 md:justify-end">
              {links.map(({ key, href }) => (
                <Link key={key} href={href} className={navLink}>
                  {t(`nav.${key}`)}
                </Link>
              ))}
              <Link href="/login" className={navLink}>
                {t('signIn')}
              </Link>
            </nav>
            <div className="-mx-2 flex md:justify-end">
              <LanguageLinks {...languages} />
            </div>
          </div>
          {/* Legal texts are still drafts: their links belong here once the owner approves them. */}
        </div>
      </footer>
    </div>
  );
}
