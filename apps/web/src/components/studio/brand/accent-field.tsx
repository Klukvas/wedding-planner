'use client';

import { AA_TEXT_CONTRAST, checkAccent, HEX_COLOR } from '@wp/core/brand/color';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { Field } from '@/components/ui/field';
import { Notice } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';

export const DEFAULT_ACCENT = '#47573b';

/** Muted inks that pass on every surface. */
const PRESETS = [DEFAULT_ACCENT, '#7a3e4a', '#1f4e5f', '#5b4a6b', '#8a4b2d', '#2f4b6e'];

export function AccentField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const t = useTranslations('studio.brand');
  const locale = useLocale();
  const hex = value.trim().toLowerCase();
  const valid = HEX_COLOR.test(hex);
  const check = valid ? checkAccent(hex) : null;
  const ratio = check
    ? Math.min(...Object.values(check.ratios)).toLocaleString(locale, {
        maximumFractionDigits: 2,
      })
    : '';

  return (
    <div className="grid gap-3">
      <div role="group" aria-label={t('presets')} className="flex flex-wrap gap-1">
        {PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={disabled}
            aria-label={t('preset', { color: preset })}
            aria-pressed={hex === preset}
            onClick={() => onChange(preset)}
            className="group flex size-11 items-center justify-center rounded-m disabled:opacity-45"
          >
            <span
              className="size-7 rounded-full group-aria-pressed:shadow-[0_0_0_2px_var(--color-bg),0_0_0_3px_var(--color-text)]"
              style={{ background: preset }}
            />
          </button>
        ))}
      </div>
      <div className="flex items-end gap-2">
        <Field label={t('hex')} className="w-40" error={value && !valid ? t('hexInvalid') : null}>
          <Input
            value={value}
            disabled={disabled}
            maxLength={7}
            spellCheck={false}
            autoCapitalize="none"
            placeholder={DEFAULT_ACCENT}
            onChange={(e) => {
              const next = e.target.value.trim();
              onChange(next && !next.startsWith('#') ? `#${next}` : next);
            }}
          />
        </Field>
        <input
          type="color"
          aria-label={t('picker')}
          disabled={disabled}
          value={valid ? hex : DEFAULT_ACCENT}
          onChange={(e) => onChange(e.target.value)}
          className={cx(
            'size-11 shrink-0 cursor-pointer rounded-m border border-line-strong bg-surface p-1 md:pointer-fine:size-10',
            'disabled:cursor-not-allowed disabled:opacity-45',
          )}
        />
      </div>
      <div role="status">
        {check?.passes ? (
          <Notice tone="ok">{t('contrastOk', { ratio })}</Notice>
        ) : check ? (
          <Notice
            tone="warn"
            action={
              <Button size="xs" disabled={disabled} onClick={() => onChange(check.suggestion!)}>
                {t('useSuggestion', { color: check.suggestion! })}
              </Button>
            }
          >
            {t('contrastLow', { ratio, needed: AA_TEXT_CONTRAST.toLocaleString(locale) })}
          </Notice>
        ) : null}
      </div>
    </div>
  );
}
