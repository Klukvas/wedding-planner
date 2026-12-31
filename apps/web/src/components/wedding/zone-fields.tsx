'use client';

import { CURRENCIES, type Currency } from '@wp/core/money';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';

const NEAR = ['Europe/Kyiv', 'Europe/Warsaw'];

export function timezoneOptions(current: string) {
  const all =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return [...new Set([current, ...NEAR, ...all])].map((value) => ({
    value,
    label: value.replace(/_/g, ' '),
  }));
}

/** Time zone and currency are worked out from the city; changing them is the rare case. */
export function ZoneFields({
  timezone,
  currency,
  currencyOnly,
  onTimezone,
  onCurrency,
}: {
  timezone: string;
  currency: Currency;
  /** The zone of an existing wedding changes together with its date, not here. */
  currencyOnly?: boolean;
  onTimezone?: (value: string) => void;
  onCurrency: (value: Currency) => void;
}) {
  const t = useTranslations('wedding.zone');
  const [open, setOpen] = useState(false);
  const money = (
    <Field label={t('currency')}>
      <Select
        value={currency}
        onValueChange={(value) => onCurrency(value as Currency)}
        options={CURRENCIES.map((value) => ({ value, label: value }))}
      />
    </Field>
  );
  if (currencyOnly) return <div className="w-32">{money}</div>;
  if (!open) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 text-small text-text-muted">
        <span>{t('summary', { timezone: timezone.replace(/_/g, ' '), currency })}</span>
        <Button
          size="xs"
          variant="quiet"
          className="-ml-1 !text-link underline decoration-link/40 underline-offset-3 hover:decoration-link"
          onClick={() => setOpen(true)}
        >
          {t('change')}
        </Button>
      </p>
    );
  }
  return (
    <div className="grid gap-3 min-[420px]:grid-cols-[minmax(0,1fr)_8rem]">
      <Field label={t('timezone')} hint={t('timezoneHint')}>
        <Select value={timezone} onValueChange={onTimezone} options={timezoneOptions(timezone)} />
      </Field>
      {money}
    </div>
  );
}
