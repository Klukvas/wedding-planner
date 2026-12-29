'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { reportingEnabled } from '@/lib/reporting/enabled';

export default function GuestError({ error, reset }: { error: unknown; reset: () => void }) {
  // Loaded only when the server reports errors; the reporter drops repeats.
  if (reportingEnabled()) {
    void import('@/lib/reporting/browser').then(({ reportError }) => reportError(error));
  }
  const t = useTranslations('common');
  return (
    <main className="flex min-h-dvh items-center justify-center px-6 py-12">
      {/* The server could not render, so no metadata named this page. */}
      <title>{t('errorTitle')}</title>
      <div className="grid max-w-md justify-items-center gap-4 text-center">
        <h1 className="font-display text-display-l">{t('errorTitle')}</h1>
        <p className="text-body-touch text-text-secondary">{t('errorBody')}</p>
        <Button variant="primary" size="guest" onClick={reset}>
          {t('retry')}
        </Button>
      </div>
    </main>
  );
}
