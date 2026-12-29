'use client';

import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { StatusSheet } from '@/components/landing/status-sheet';
import { Button, ButtonLink } from '@/components/ui/button';
import { reportingEnabled } from '@/lib/reporting/enabled';

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  // Loaded only when the server reports errors; the reporter drops repeats.
  if (reportingEnabled()) {
    void import('@/lib/reporting/browser').then(({ reportError }) => reportError(error));
  }
  const t = useTranslations('common');
  const digest = (error as { digest?: string } | null)?.digest;
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <StatusSheet
      title={t('errorTitle')}
      body={t('errorBody')}
      note={digest ? t('errorCode', { code: digest }) : undefined}
    >
      <Button variant="primary" onClick={() => retry()}>
        {t('retry')}
      </Button>
      <ButtonLink href="/" variant="quiet">
        {t('home')}
      </ButtonLink>
    </StatusSheet>
  );
}
