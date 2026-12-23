'use client';

import { useMutation } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Textarea } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { LOCALE_NAMES } from '@/lib/locales';
import { useErrorText } from '@/lib/query/use-error-text';

export const SHARE_TEXT_MAX = 300;

/** The part of the site editor's answer this dialog reads and writes. */
export interface SiteTexts {
  version: number;
  content: Partial<Record<Locale, { shareText?: string }>>;
}

export function ShareTextDialog({
  weddingId,
  site,
  locales,
  initialLocale,
  onSaved,
  onClose,
}: {
  weddingId: string;
  site: SiteTexts;
  locales: readonly Locale[];
  initialLocale: Locale;
  onSaved: () => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useTranslations('send.text');
  const common = useTranslations('common');
  const errorText = useErrorText();
  const toast = useToast();
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [texts, setTexts] = useState(() =>
    Object.fromEntries(locales.map((l) => [l, site.content[l]?.shareText ?? ''])),
  );

  const save = useMutation({
    meta: { silent: true },
    mutationFn: () => {
      // The field replaces all texts, so everything else goes back as it was read.
      const content = { ...site.content };
      for (const l of locales) {
        const { shareText: _old, ...rest } = content[l] ?? {};
        const next = texts[l]?.trim();
        content[l] = next ? { ...rest, shareText: next } : rest;
      }
      return api(`/weddings/${weddingId}/site`, {
        method: 'PATCH',
        body: { version: site.version, content },
      });
    },
    onSuccess: async () => {
      await onSaved();
      toast({ message: common('saved') });
      onClose();
    },
    onError: (error) => {
      // Somebody else edited the site: read it again, keep what was typed here.
      if (error instanceof ApiError && error.code === 'stale_version') void onSaved();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!save.isPending) save.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('title')}
      description={t('intro')}
      footer={
        <>
          <Button onClick={onClose}>{common('cancel')}</Button>
          <Button type="submit" form="share-text" variant="primary" loading={save.isPending}>
            {common('save')}
          </Button>
        </>
      }
    >
      <form id="share-text" onSubmit={submit} method="post" className="grid gap-3">
        {save.error ? <InlineError>{errorText(save.error)}</InlineError> : null}
        {locales.length > 1 ? (
          <Segmented<Locale>
            label={t('language')}
            value={locale}
            onValueChange={setLocale}
            options={locales.map((value) => ({ value, label: LOCALE_NAMES[value].name }))}
          />
        ) : null}
        <Field label={t('label')} hint={t('hint', { max: SHARE_TEXT_MAX })}>
          <Textarea
            rows={5}
            lang={locale}
            value={texts[locale] ?? ''}
            maxLength={SHARE_TEXT_MAX}
            onChange={(event) =>
              setTexts((current) => ({ ...current, [locale]: event.target.value }))
            }
          />
        </Field>
      </form>
    </Dialog>
  );
}
