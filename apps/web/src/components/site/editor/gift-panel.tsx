'use client';

import { giftSchema, type Gift } from '@wp/core/contracts/site';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TextField } from './text-field';
import type { PanelProps } from './types';

interface Form {
  mono: string;
  blik: string;
  recipient: string;
  iban: string;
  bankName: string;
  title: string;
}

const toForm = (gift: Gift | null): Form => ({
  mono: gift?.monoJarUrl ?? '',
  blik: gift?.blikPhone ?? '',
  recipient: gift?.bank?.recipient ?? '',
  iban: gift?.bank?.iban ?? '',
  bankName: gift?.bank?.bankName ?? '',
  title: gift?.bank?.title ?? '',
});

/** What can be saved of the form; a half-typed group keeps what was saved before. */
export function readGift(form: Form, saved: Gift | null) {
  const invalid = new Set<'mono' | 'blik' | 'iban' | 'recipient'>();
  const gift: Gift = {};

  if (form.mono.trim()) {
    const parsed = giftSchema.safeParse({ monoJarUrl: form.mono });
    if (parsed.success) gift.monoJarUrl = parsed.data.monoJarUrl;
    else {
      invalid.add('mono');
      gift.monoJarUrl = saved?.monoJarUrl;
    }
  }
  if (form.blik.trim()) {
    const parsed = giftSchema.safeParse({ blikPhone: form.blik });
    if (parsed.success) gift.blikPhone = parsed.data.blikPhone;
    else {
      invalid.add('blik');
      gift.blikPhone = saved?.blikPhone;
    }
  }
  const { recipient, iban, bankName, title } = form;
  if ([recipient, iban, bankName, title].some((value) => value.trim())) {
    const parsed = giftSchema.safeParse({ bank: { recipient, iban, bankName, title } });
    if (parsed.success) gift.bank = parsed.data.bank;
    else {
      for (const issue of parsed.error.issues) {
        const key = issue.path[1];
        if (key === 'iban' || key === 'recipient') invalid.add(key);
      }
      gift.bank = saved?.bank;
    }
  }
  const empty = !gift.monoJarUrl && !gift.blikPhone && !gift.bank;
  return { gift: empty ? null : gift, invalid };
}

export function GiftPanel({ draft }: PanelProps) {
  const t = useTranslations('site.editor.gift');
  const { view, change } = draft;
  const [form, setForm] = useState<Form>(() => toForm(view.gift));
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const { invalid } = readGift(form, view.gift);

  const field = (key: keyof Form) => ({
    value: form[key],
    onValueChange: (value: string) => {
      const next = { ...form, [key]: value };
      setForm(next);
      change({ gift: readGift(next, view.gift).gift });
    },
    // An error is told once the person has moved on, not while typing.
    onBlur: () => setLeft((seen) => new Set(seen).add(key)),
  });
  const error = (key: 'mono' | 'blik' | 'iban' | 'recipient') =>
    left.has(key) && invalid.has(key)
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
