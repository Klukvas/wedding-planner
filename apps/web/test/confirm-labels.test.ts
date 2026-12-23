import { LOCALES, type Locale } from '@wp/config/locales';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const messages = (locale: Locale, file: string) =>
  JSON.parse(
    readFileSync(new URL(`../../../messages/${locale}/${file}.json`, import.meta.url), 'utf8'),
  ) as Record<string, Record<string, string>>;

const VERB: Record<Locale, RegExp> = { uk: /^Видалити /, pl: /^Usuń /, en: /^Delete / };

// The red button is what gets read before the click: it has to say what it does.
describe.each(LOCALES)('delete confirmations in %s', (locale) => {
  it('name the action and the object on the button', () => {
    const { delete: budget } = messages(locale, 'budget');
    const labels = [
      budget!.itemConfirm,
      budget!.categoryConfirm,
      budget!.vendorConfirm,
      budget!.paymentConfirm,
      (messages(locale, 'timeline') as unknown as Record<string, string>).deleteConfirm,
    ];
    for (const label of labels) expect(label).toMatch(VERB[locale]);
  });

  it.each([
    ['components/budget/dialogs.tsx', /label: t\('delete\.\w+Confirm'\)/g, 4],
    ['components/timeline/item-dialog.tsx', /label: t\('deleteConfirm'\)/g, 1],
  ])('are what %s passes to the dialog', (file, pattern, count) => {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    expect(source.match(pattern)).toHaveLength(count);
  });
});
