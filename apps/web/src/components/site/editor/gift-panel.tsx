'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useUnsavedChanges } from '@/lib/unsaved';
import {
  giftFields,
  readGift,
  rebased,
  settle,
  typedOver,
  type GiftError,
  type GiftFields,
} from './gift-form';
import { TextField } from './text-field';
import type { PanelProps } from './types';
import type { SiteDraft } from './use-site-draft';

/** Held by the editor rather than the tab, so switching tabs forgets nothing. */
export function useGiftForm({ view, state, change }: SiteDraft) {
  const [edits, setEdits] = useState<Partial<GiftFields>>({});
  const [based, setBased] = useState<Partial<GiftFields>>({});
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const form = { ...giftFields(view.gift), ...edits };
  const { invalid } = readGift(form, view.gift);
  useUnsavedChanges(invalid.size > 0);

  return {
    invalid,
    field: (key: keyof GiftFields) => ({
      value: form[key],
      onValueChange: (value: string) => {
        const typed = { ...edits, [key]: value };
        setEdits(typed);
        const read = readGift({ ...form, [key]: value }, view.gift);
        // Only the fields still being typed in have a starting point to remember.
        const from = Object.fromEntries(
          (Object.keys(typed) as (keyof GiftFields)[]).map((field) => [
            field,
            (field in edits ? based[field] : undefined) ?? giftFields(view.gift)[field],
          ]),
        );
        const older = typedOver(view.gift, from);
        change({ gift: read.gift }, older === undefined ? state : { ...state, gift: older });
        setBased(rebased(from, read.gift, read.invalid));
      },
      // An error is told once the person has moved on, not while typing.
      onBlur: () => {
        setLeft((seen) => new Set(seen).add(key));
        setEdits((now) => settle(now, key, view.gift));
      },
    }),
    shows: (key: GiftError) => left.has(key) && invalid.has(key),
  };
}

export function GiftPanel({ form }: PanelProps & { form: ReturnType<typeof useGiftForm> }) {
  const t = useTranslations('site.editor.gift');
  const { field } = form;
  const error = (key: GiftError) =>
    form.shows(key)
      ? t(`errors.${key === 'mono' ? 'jar' : key === 'blik' ? 'phone' : key}`)
      : undefined;

  return (
    <div className="grid gap-6">
      <p className="text-small text-text-muted">{t('hint')}</p>
      <TextField
        label={t('mono')}
        hint={t('monoHint')}
        type="url"
        inputMode="url"
        max={200}
        error={error('mono')}
        {...field('mono')}
      />
      <TextField
        label={t('blik')}
        type="tel"
        inputMode="tel"
        max={32}
        placeholder="+48 600 000 000"
        error={error('blik')}
        {...field('blik')}
      />
      <fieldset className="grid min-w-0 gap-4">
        <legend className="mb-3 w-full border-b border-line-strong pb-2 font-display text-display-s">
          {t('bank')}
        </legend>
        <TextField
          label={t('recipient')}
          max={120}
          error={error('recipient')}
          {...field('recipient')}
        />
        <TextField label={t('iban')} max={60} error={error('iban')} {...field('iban')} />
        <TextField label={t('bankName')} max={80} {...field('bankName')} />
        <TextField label={t('purpose')} max={120} {...field('title')} />
      </fieldset>
    </div>
  );
}
