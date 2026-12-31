import { LOCALES, type Locale } from '@wp/config/locales';
import { createTranslator } from 'next-intl';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Hero } from '../src/components/landing/hero.js';
import en from '../../../messages/en/landing.json';
import pl from '../../../messages/pl/landing.json';
import uk from '../../../messages/uk/landing.json';

const messages = { uk, pl, en };
const greetings = {
  uk: 'Дорогі наші Василь, Соломія, Вікторія і Дмитро',
  pl: 'Kochani Dawid, Weronika, Aleksandra i Grzegorz',
  en: 'Dear George, Alice, Amelia and Noah',
};

vi.mock('@/components/ui/cx', () => import('../src/components/ui/cx.js'));
vi.mock('@/components/ui/button', () => import('../src/components/ui/button.js'));
vi.mock('next-intl/server', () => ({
  getTranslations: ({ locale, namespace }: { locale: Locale; namespace: 'landing' }) =>
    createTranslator({ locale, messages: { landing: messages[locale] }, namespace }),
}));
vi.mock('../src/components/landing/shots.js', () => ({
  SHOTS: Object.fromEntries(
    ['uk', 'pl', 'en'].map((locale) => {
      const image = (ext: string) => ({ src: `/${locale}.${ext}`, width: 520, height: 1113 });
      return [locale, { letter: { avif: image('avif'), webp: image('webp') } }];
    }),
  ),
}));

it.each(LOCALES)(
  'renders the %s greeting and prioritises the letter in the server HTML',
  async (locale) => {
    const html = renderToStaticMarkup(await Hero({ locale }));
    expect(html).toContain(`>${messages[locale].hero.title}</h1>`);
    const image = html.match(/<img [^>]+>/)?.[0];
    expect(image).toContain(`src="/${locale}.webp"`);
    expect(image).toMatch(new RegExp(`alt="[^"]*${greetings[locale]}[^"]*"`));
    expect(image).toContain('width="520" height="1113"');
    expect(image).toContain('loading="eager"');
    expect(image).toMatch(/fetchpriority="high"/i);
  },
);

it('only translates the letter and leaves it raised for reduced motion, no scripts and print', () => {
  const sheet = readFileSync(
    new URL('../src/components/landing/hero.module.css', import.meta.url),
    'utf8',
  );
  expect(sheet.match(/@keyframes/g)).toHaveLength(1);
  expect(sheet).toMatch(
    /@keyframes rise\s*\{\s*from\s*\{\s*transform: translateY\([\d.]+%\);\s*\}\s*\}/,
  );
  expect(sheet).toMatch(/\.letter\s*\{\s*animation: rise 1\.5s var\(--ease-curve\);/);
  expect(sheet).toMatch(
    /@media \(prefers-reduced-motion: reduce\), \(scripting: none\), print\s*\{\s*\.letter\s*\{\s*animation: none;/,
  );
});

it('keeps the letter’s edge visible without a box shadow on the moving sheet', () => {
  const sheet = readFileSync(
    new URL('../src/components/landing/hero.module.css', import.meta.url),
    'utf8',
  );
  const letter = sheet.match(/\.envelope \.letter \{([^}]*)\}/)?.[1] ?? '';
  expect(letter).toContain('background-color: var(--letter-paper);');
  expect(letter).toContain('outline: 1px solid var(--color-line-strong);');
  expect(letter).toContain('box-shadow: none;');
  expect(letter).toMatch(/filter: drop-shadow\(/);
  // The paper of the picture, shown before the image arrives: white, not the template's cream.
  expect(sheet).toContain('--letter-paper: #ffffff;');
});
