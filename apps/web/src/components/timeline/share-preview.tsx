'use client';

import type { Locale } from '@wp/config/locales';
import type { SharePreviewDto } from '@wp/core/contracts/timeline';
import { NextIntlClientProvider, useLocale, useTranslations } from 'next-intl';
import { useState, type MouseEvent } from 'react';
import { accentStyle } from '@/components/access/accent';
import { Notice } from '@/components/ui/inline-error';
import type { ShareSettings } from '@/i18n/timeline-messages';
import { PublicTimeline } from './public-timeline';
import { closingDate, closingTime } from './share-model';

// Keep the cabinet URL and history intact, including for the "now" and "next" links.
function followAnchor(event: MouseEvent<HTMLDivElement>) {
  const anchor = (event.target as Element).closest('a[href^="#"]');
  if (!anchor) return;
  event.preventDefault();
  const target = document.getElementById(anchor.getAttribute('href')!.slice(1));
  if (!target || !event.currentTarget.contains(target)) return;
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start' });
}

export function SharePreview({
  preview,
  sharing,
}: {
  preview: SharePreviewDto;
  sharing: ShareSettings;
}) {
  const t = useTranslations('timeline.shares');
  const cabinet = useLocale() as Locale;
  const { view } = preview;
  const [locale, setLocale] = useState(
    view.locales.includes(cabinet) ? cabinet : view.defaultLocale,
  );
  const numbers = view.contacts?.filter((contact) => contact.phoneE164) ?? [];
  return (
    <div className="grid grid-cols-1 gap-4">
      <Notice>
        <p>
          {t('closes', {
            date: closingDate(preview, cabinet),
            time: closingTime(preview, cabinet),
          })}
        </p>
        {numbers.length ? (
          <>
            <p className="mt-2">{t('numbers')}</p>
            <ul className="mt-1 grid gap-1">
              {numbers.map((person, index) => (
                <li key={index}>
                  {person.name} · <span className="tabular-nums">{person.phoneE164}</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </Notice>
      <div
        className="rounded-m border border-line bg-bg"
        style={accentStyle(view.brand.accentColor)}
        onClick={followAnchor}
      >
        <NextIntlClientProvider locale={locale} messages={sharing.messages[locale]}>
          <PublicTimeline view={view} brandName={sharing.brandName} onLanguage={setLocale} />
        </NextIntlClientProvider>
      </div>
    </div>
  );
}
