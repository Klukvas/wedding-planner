'use client';

import { useMutation } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { RadioGroup } from '@/components/ui/radio-group';
import { ApiError, readReply } from '@/lib/api/error';
import { useErrorText } from '@/lib/query/use-error-text';
import { weddingPath } from './queries';

type Format = 'csv' | 'xlsx';

/** The file name the server chose; it says so when the list holds diet notes. */
const nameFrom = (response: Response, format: Format) =>
  /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ??
  `guests.${format}`;

async function download(path: string, format: Format): Promise<void> {
  // Fetched rather than linked, so a refusal is a sentence here and not a page of JSON.
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, { credentials: 'same-origin' });
  } catch {
    throw new ApiError('network', 0);
  }
  if (!response.ok) await readReply(response);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = nameFrom(response, format);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function ExportDialog({
  weddingId,
  dietary,
  onClose,
}: {
  weddingId: string;
  /** Whether this person may see diet and allergy notes at all. */
  dietary: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('guests.export');
  const common = useTranslations('common');
  const locale = useLocale();
  const errorText = useErrorText();
  const [format, setFormat] = useState<Format>('xlsx');
  const [withDietary, setWithDietary] = useState(false);
  const save = useMutation({
    meta: { silent: true },
    mutationFn: () =>
      download(
        `${weddingPath(weddingId)}/guests/export?format=${format}&locale=${locale}&dietary=${String(withDietary)}`,
        format,
      ),
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('title')}
      description={t('intro')}
      footer={
        <>
          <Button onClick={onClose}>{common('cancel')}</Button>
          <Button
            variant="primary"
            icon={Download}
            loading={save.isPending}
            onClick={() => !save.isPending && save.mutate()}
          >
            {t('download')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {save.error ? <InlineError>{errorText(save.error)}</InlineError> : null}
        <RadioGroup<Format>
          legend={t('format')}
          value={format}
          onValueChange={setFormat}
          options={[
            { value: 'xlsx', label: t('xlsx') },
            { value: 'csv', label: t('csv') },
          ]}
        />
        {dietary ? (
          <div className="border-t border-line pt-3">
            <Checkbox
              label={t('dietary')}
              hint={t('dietaryHint')}
              checked={withDietary}
              onChange={(event) => setWithDietary(event.target.checked)}
            />
            {withDietary ? (
              <Notice tone="warn" className="mt-2">
                {t('dietaryWarning')}
              </Notice>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
