'use client';

import type { Locale } from '@wp/config/locales';
import { CITIES } from '@wp/core/guests/cities';
import { useLocale, useTranslations } from 'next-intl';
import { Chip, ChipGroup } from '@/components/ui/chips';

const POPULAR = ['Київ', 'Львів', 'Одеса', 'Варшава', 'Краків', 'Вроцлав'];
const fold = (value: string) => value.trim().toLocaleLowerCase('uk');

/** One tap instead of typing; any other town can still be written by hand. */
export function CitySuggestions({
  value,
  onPick,
}: {
  value: string;
  onPick: (city: string) => void;
}) {
  const t = useTranslations('wedding.wizard.city');
  const locale = useLocale() as Locale;
  const typed = fold(value);
  const exact = CITIES.some((city) => [city.uk, city.pl, city.en].some((n) => fold(n) === typed));
  const found =
    typed === '' || exact
      ? POPULAR.map((name) => CITIES.find((c) => c.uk === name)!)
      : CITIES.filter((city) =>
          [city.uk, city.pl, city.en].some((n) => fold(n).startsWith(typed)),
        ).slice(0, 6);
  if (found.length === 0) return null;
  return (
    <ChipGroup label={t('suggestions')}>
      {found.map((city) => (
        <Chip
          key={city.uk}
          active={[city.uk, city.pl, city.en].some((n) => fold(n) === typed)}
          onClick={() => onPick(city[locale])}
        >
          {city[locale]}
        </Chip>
      ))}
    </ChipGroup>
  );
}
