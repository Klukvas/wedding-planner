import { LOCALES } from '@wp/config/locales';
import { describe, expect, it } from 'vitest';
import { mailStrings } from '../../src/mail/messages.js';
import { householdEmail } from '../../src/mail/templates.js';

const possibleSources = {
  uk: /Пара, команда студії.*могли внести або імпортувати ваші дані/,
  pl: /Para młoda, zespół studia.*mogły wprowadzić lub zaimportować Wasze dane/,
  en: /Your details may have been entered or imported by the couple, the studio team/,
};

describe.each(LOCALES)('guest mail in %s', (locale) => {
  const strings = mailStrings(locale);
  const { source, policy } = strings.guestPrivacy;
  const url = 'https://wedding.test/i/personal-token';
  const unsubscribeUrl = 'https://wedding.test/unsubscribe/private';
  const policyUrl = `https://documents.test/${locale}/privacy`;

  it('names the couple and studio as possible sources of guest details', () => {
    expect(source).toMatch(possibleSources[locale]);
  });

  it.each(['invitation', 'reminder'] as const)(
    'keeps a separate source notice in each version of the %s',
    (purpose) => {
      const own = purpose === 'invitation' ? strings.householdInvite : strings.householdReminder;
      for (const message of [undefined, 'A personal message\nSee you there']) {
        for (const enabled of [false, true]) {
          const mail = householdEmail(
            { locale, brandName: 'Test' },
            {
              purpose,
              partner1Name: 'Alex',
              partner2Name: 'Sam',
              weddingDate: '2030-06-01',
              city: 'Kyiv',
              deadline: null,
              message,
              url,
              unsubscribeUrl,
              policyUrl: enabled ? policyUrl : undefined,
            },
          );
          for (const body of [mail.html, mail.text]) {
            expect(body).toContain(message ? 'A personal message' : own.body);
            expect(body).toContain(url);
            expect(body).toContain(own.note);
            expect(body.split(source)).toHaveLength(2);
            expect(body.indexOf(source)).toBeGreaterThan(body.indexOf(own.note));
            expect(body.indexOf(source)).toBeLessThan(body.indexOf(unsubscribeUrl));
            expect(body.includes(policy)).toBe(enabled);
            expect(body.includes('documents.test')).toBe(enabled);
          }
          if (enabled) {
            expect(mail.text.split('\n')).toContain(`${policy}: ${policyUrl}`);
            const link = mail.html.match(/<a [^>]*documents\.test[^>]*>/g);
            expect(link).toHaveLength(1);
            expect(link![0]).toContain(`href="${policyUrl}"`);
            expect(link![0]).toContain('min-height:44px');
          }
        }
      }
    },
  );
});
