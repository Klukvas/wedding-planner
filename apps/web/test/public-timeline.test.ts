import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import en from '../../../messages/en/timeline.json';
import pl from '../../../messages/pl/timeline.json';
import uk from '../../../messages/uk/timeline.json';
import { PublicAddresses } from '../src/components/timeline/public-addresses.js';
import { PublicContacts } from '../src/components/timeline/public-contacts.js';

const dictionaries = { uk, pl, en };
const describe = () => 'Dinner · 29 March 2027';
function render(children: ReactNode, locale: keyof typeof dictionaries) {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale,
      timeZone: 'UTC',
      messages: { timeline: dictionaries[locale] },
      children,
    }),
  );
}

it.each([
  ['uk', '1 контакт', '2 контакти', '5 контактів', '21 контакт'],
  ['pl', '1 kontakt', '2 kontakty', '5 kontaktów', '21 kontaktów'],
  ['en', '1 contact', '2 contacts', '5 contacts', '21 contacts'],
] as const)('shows the count and recipient call action in %s', (locale, ...forms) => {
  const timeline = dictionaries[locale];
  const t = createTranslator({ locale, messages: timeline });
  expect([1, 2, 5, 21].map((count) => t('shares.count', { count }))).toEqual(forms);
  const contact = {
    name: 'Ola',
    phoneE164: '+380670013945',
    role: 'host' as const,
    company: null,
    callFor: 'Music',
    arrivalTime: '15:20',
    event: { kind: 'banquet', title: null, date: '2027-03-29' },
  };
  const html = render(createElement(PublicContacts, { contacts: [contact], describe }), locale);
  expect(html).toContain('href="tel:+380670013945"');
  expect(html).toContain('>+380670013945</span>');
  expect(html).toContain(`aria-label="${t('public.callName', { name: 'Ola' })}"`);
  expect(html).toContain(timeline.public.call);
  expect(html).toContain(timeline.contacts.roles.host);
  expect(html).toContain('Music');
  expect(html).toContain('15:20');
  expect(html).toContain(describe());
  const noCall = render(
    createElement(PublicContacts, {
      contacts: [null, 'javascript:alert(1)'].map((phoneE164) => ({
        ...contact,
        event: undefined,
        phoneE164,
      })),
      describe,
    }),
    locale,
  );
  expect(noCall).not.toContain('href=');
  expect(noCall).not.toContain('15:20');
});

it('opens the address search without a referrer when a stored map is unsafe', () => {
  const html = render(
    createElement(PublicAddresses, {
      addresses: [
        {
          kind: 'banquet',
          title: null,
          date: '2027-03-29',
          venueName: null,
          latitude: null,
          longitude: null,
          address: 'Rynek 5',
          mapUrl: 'javascript:alert(1)',
        },
      ],
      describe,
    }),
    'pl',
  );
  expect(html).not.toContain('javascript:');
  expect(html).toContain('href="https://www.google.com/maps/search/');
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain(pl.public.map);
});
