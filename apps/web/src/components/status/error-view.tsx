'use client';

import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { Button, ButtonLink } from '@/components/ui/button';
import { reportingEnabled } from '@/lib/reporting/enabled';
import { StatusPage } from './status-page';

export default function ErrorView({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations('common');
  const digest = (error as { digest?: string } | null)?.digest;
  useEffect(() => {
    console.error(error);
    // A digest means the server failed, and it has reported that itself.
    if (reportingEnabled() && !digest) {
      void import('@/lib/reporting/browser').then(({ reportError }) => reportError(error));
    }
  }, [error, digest]);
  return (
    <StatusPage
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
    </StatusPage>
  );
}
