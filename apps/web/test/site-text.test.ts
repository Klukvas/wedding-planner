import { describe, expect, it } from 'vitest';
import uk from '../../../messages/uk/invitation.json';
import pl from '../../../messages/pl/invitation.json';
import { cardModel } from '../src/components/invitation/card-model';
import { dayMonth, noWidow } from '../src/components/invitation/text';

const translate = (messages: unknown) => (key: string) =>
  String(key.split('.').reduce((node, part) => (node as never)?.[part], messages));

const card = (locale: 'uk' | 'pl', addressees: string[], greeting?: string) =>
  cardModel({
    locale,
    fallback: locale,
    wedding: { partner1Name: 'Олена', partner2Name: 'Тарас', date: '2027-06-19' },
    events: [],
    content: greeting ? { [locale]: { greeting } } : {},
    addressees,
    t: translate(locale === 'uk' ? uk : pl) as never,
  });

describe('card words', () => {
  it('does not address one guest in the plural', () => {
    expect(card('uk', ['Василь'])).toMatchObject({
      addressees: 'Василь',
      salutation: 'Це запрошення особисто для вас.',
      solo: true,
    });
    expect(card('pl', ['Paweł']).salutation).toBe('To zaproszenie jest specjalnie dla Ciebie.');
    expect(card('uk', ['Назар', 'Анна']).salutation).toBe('Дорогі наші');
    expect(card('uk', []).salutation).toBe('Дорогі наші');
    expect(card('uk', ['Василь'], 'Дорогий')).toMatchObject({
      salutation: 'Дорогий',
      solo: false,
      single: true,
    });
  });

  it('leaves no word alone on the last line', () => {
    expect(card('uk', []).intro).toMatch(/наше\u00a0весілля$/);
    expect(card('pl', []).intro).toMatch(/nasz\u00a0ślub$/);
    expect(noWidow('Перший рядок тут\nдругий рядок теж')).toBe(
      'Перший рядок\u00a0тут\nдругий рядок\u00a0теж',
    );
    // Two long words tied together would only overflow a narrow card.
    expect(noWidow('та неперевершеності найчарівнішого')).not.toContain('\u00a0');
  });

  it('names the place of the wedding day, not of a gathering before it', () => {
    const event = (date: string, venueName: string) =>
      ({ date, venueName, startTime: '12:00', kind: 'other', title: {} }) as never;
    const model = cardModel({
      locale: 'uk',
      fallback: 'uk',
      wedding: { partner1Name: 'А', partner2Name: 'Б', date: '2027-06-19' },
      events: [event('2027-06-18', 'Кавʼярня'), event('2027-06-19', 'Ратуша')],
      addressees: [],
      t: translate(uk) as never,
    });
    expect(model.venue).toBe('Ратуша');
  });

  it('keeps a day with its month', () => {
    expect(dayMonth('2027-06-18', 'pl')).toBe('18\u00a0czerwca');
  });
});
