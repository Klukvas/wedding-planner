import { bulkGuestsSchema } from '@wp/core/contracts/guests';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import en from '../../../messages/en/guests.json';
import pl from '../../../messages/pl/guests.json';
import uk from '../../../messages/uk/guests.json';
import { confirmRemoval } from '../src/components/guests/removal.js';
import { RemovalImpact } from '../src/components/guests/removal-impact.js';
import { refreshDayPlan } from '../src/lib/query/day-plan.js';

const locales = { uk, pl, en };

function warning(locale: keyof typeof locales, dayContacts?: number, seats = 0, dietaryNotes = 0) {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale,
      timeZone: 'UTC',
      messages: { guests: locales[locale] },
      children: createElement(RemovalImpact, { impact: { seats, dietaryNotes, dayContacts } }),
    }),
  );
}

it.each([
  ['uk', '1 контакт', '2 контакти', '5 контактів', '21 контакт'],
  ['pl', '1 kontakt', '2 kontakty', '5 kontaktów', '21 kontaktów'],
  ['en', '1 day contact', '2 day contacts', '5 day contacts', '21 day contacts'],
] as const)(
  'renders contact losses alone or together with seats and notes in %s',
  (locale, one, two, five, many) => {
    expect(warning(locale, 1)).toContain(one);
    expect(warning(locale, 2)).toContain(two);
    expect(warning(locale, 5)).toContain(five);
    expect(warning(locale, 21)).toContain(many);
    expect(warning(locale, 1)).not.toContain('0');
    expect(warning(locale, 2, 3, 4)).toContain('3');
    expect(warning(locale, 2, 3, 4)).toContain('4');
    expect(warning(locale, undefined)).toContain(locales[locale].removal.linked);
    expect(warning(locale, 0, 1)).not.toContain(locales[locale].removal.linked);
  },
);

it('sends the warned household members and counts in the bulk JSON body', () => {
  const impact = {
    seats: 0,
    dietaryNotes: 2,
    dayContacts: 1,
    guestIds: ['a', 'b'],
    guestNames: ['Alice', 'Bob'],
  };
  const expected = {
    confirm: true,
    confirmedGuestIds: ['a', 'b'],
    confirmedDayContacts: 1,
    confirmedSeats: 0,
    confirmedDietaryNotes: 2,
  };
  expect(
    bulkGuestsSchema.parse({
      action: 'delete',
      householdIds: ['h'],
      ...confirmRemoval(impact),
    }),
  ).toMatchObject(expected);
  expect(confirmRemoval({ seats: 1, dietaryNotes: 0, dayContacts: 0 }).confirmedDayContacts).toBe(
    0,
  );
});

it('renders each affected person once, preferring current names and retaining namesakes', () => {
  const render = (guestNames?: string[]) =>
    renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale: 'en',
        timeZone: 'UTC',
        messages: { guests: en },
        children: createElement(RemovalImpact, {
          names: ['Old', 'Sam'],
          impact: { seats: 0, dietaryNotes: 1, guestNames, guestIds: ['a', 'b'] },
        }),
      }),
    );
  expect(render(['Sam', 'Sam'])).toContain('Sam, Sam');
  expect(render(['Sam', 'Sam'])).not.toContain('Old');
  expect(render(['New', 'Sam']).match(/Sam/g)).toHaveLength(1);
  expect(render()).toContain('Old, Sam');
  expect(render([])).toContain('Old, Sam');
});

it('drops inactive copies and reloads active data for just this wedding', async () => {
  const client = new QueryClient();
  for (const key of ['day-contacts', 'timeline', 'timeline-shares']) {
    client.setQueryData([key, 'here'], 'before');
    client.setQueryData([key, 'other'], 'unchanged');
  }
  client.setQueryData(['day-contacts', 'here', 'guest'], 'candidates');
  const read = vi.fn(async () => 'after');
  const observer = new QueryObserver(client, {
    queryKey: ['timeline', 'here'],
    queryFn: read,
    staleTime: Infinity,
  });
  const stop = observer.subscribe(() => {});
  try {
    await refreshDayPlan(client, 'here');
    expect(read).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(['timeline', 'here'])).toBe('after');
    expect(client.getQueryData(['day-contacts', 'here'])).toBeUndefined();
    expect(client.getQueryData(['day-contacts', 'here', 'guest'])).toBeUndefined();
    expect(client.getQueryData(['timeline-shares', 'here'])).toBeUndefined();
    for (const key of ['day-contacts', 'timeline', 'timeline-shares']) {
      expect(client.getQueryData([key, 'other'])).toBe('unchanged');
    }
  } finally {
    stop();
    client.clear();
  }
});
