'use client';

import type { Locale } from '@wp/config/locales';
import type { LocalizedText } from '@wp/core/contracts/events';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { LOCALE_NAMES } from '@/lib/locales';

export type Texts = Record<Locale, string>;

export const texts = (value: LocalizedText | null | undefined): Texts => ({
  uk: value?.uk ?? '',
  pl: value?.pl ?? '',
  en: value?.en ?? '',
});

/** null when nothing was written in any language. */
export const textValue = (value: Texts): LocalizedText | null => {
  const filled = Object.entries(value)
    .map(([locale, text]) => [locale, text.trim()] as const)
    .filter(([, text]) => text);
  return filled.length > 0 ? Object.fromEntries(filled) : null;
};

/** One control per language guests of this wedding can read. */
export function LocalizedFields({
  label,
  hint,
  locales,
  value,
  onChange,
  maxLength,
  multiline,
  error,
  disabled,
}: {
  label: string;
  hint?: string;
  locales: readonly Locale[];
  value: Texts;
  onChange: (value: Texts) => void;
  maxLength: number;
  multiline?: boolean;
  /** Shown on the first control: the text is missing altogether. */
  error?: string | null;
  disabled?: boolean;
}) {
  // A language switched off keeps its text visible, so nothing is lost out of sight.
  const shown = (Object.keys(value) as Locale[]).filter(
    (locale) => locales.includes(locale) || value[locale],
  );
  return (
    <div className="grid gap-3">
      {shown.map((locale, index) => {
        const Control = multiline ? Textarea : Input;
        return (
          <Field
            key={locale}
            label={shown.length > 1 ? `${label} · ${LOCALE_NAMES[locale].name}` : label}
            hint={index === shown.length - 1 ? hint : null}
            error={index === 0 ? error : null}
          >
            <Control
              value={value[locale]}
              onChange={(event) => onChange({ ...value, [locale]: event.target.value })}
              maxLength={maxLength}
              lang={locale}
              disabled={disabled}
            />
          </Field>
        );
      })}
    </div>
  );
}
