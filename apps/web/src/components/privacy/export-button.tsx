'use client';

import { useMutation } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { useErrorText } from '@/lib/query/use-error-text';
import { downloadFile, formatSize } from './download';

/** Asks for the archive, shows how much has arrived and saves it. */
export function ExportButton({ path, sensitive }: { path: string; sensitive?: boolean }) {
  const t = useTranslations('privacy.export');
  const locale = useLocale();
  const errorText = useErrorText();
  const [received, setReceived] = useState(0);
  const save = useMutation({
    meta: { silent: true },
    mutationFn: () => {
      setReceived(0);
      return downloadFile(path, 'data.zip', setReceived);
    },
  });
  return (
    <>
      <Button icon={Download} loading={save.isPending} onClick={() => save.mutate()}>
        {t('button')}
      </Button>
      <p role="status" className="text-small text-text-muted empty:hidden">
        {save.isPending
          ? received > 0
            ? t('received', { size: formatSize(received, locale) })
            : t('preparing')
          : save.data
            ? t('done', { name: save.data })
            : null}
      </p>
      {save.data && sensitive ? <Notice tone="warn">{t('sensitive')}</Notice> : null}
      {save.error ? <InlineError>{errorText(save.error)}</InlineError> : null}
    </>
  );
}
