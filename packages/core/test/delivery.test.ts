import { describe, expect, it } from 'vitest';
import {
  channelLinks,
  clipText,
  digestSlot,
  formatDay,
  isMailDaytime,
  phoneDigits,
  plainShareText,
  sharePayload,
  shareText,
  telegramShareUrl,
  VIBER_TEXT_LIMIT,
  viberShareUrl,
  whatsappShareUrl,
} from '../src/delivery/index.js';
import { resolveLocal } from '../src/time.js';

const url = 'https://wed.example/i/Ab3dEf6hIj9kLm2nOp5qRs';
const text = 'Олена і Тарас: «Zaproszenie» & żółć + 100% #1 ?\nnowa linia';
const content = { url, text };
const param = (link: string, name: string) =>
  new URLSearchParams(link.slice(link.indexOf('?') + 1)).get(name);

describe('channel links', () => {
  it('puts the link and the text of Telegram in separate parameters', () => {
    const link = telegramShareUrl(content);
    expect(link).toBe(
      `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`,
    );
    expect(param(link, 'url')).toBe(url);
    expect(param(link, 'text')).toBe(text);
  });

  it('never repeats a link that the text already contains', () => {
    const link = telegramShareUrl({ url, text: `Привіт ${url}` });
    expect(param(link, 'text')).toBe('Привіт');
    expect(plainShareText({ url, text: `Привіт ${url}` })).toBe(`Привіт\n${url}`);
  });

  it('addresses WhatsApp by the E.164 digits, or lets the sender choose', () => {
    const direct = whatsappShareUrl(content, '+380671234567');
    expect(direct.startsWith('https://wa.me/380671234567?text=')).toBe(true);
    expect(param(direct, 'text')).toBe(`${text} ${url}`);
    for (const phone of [null, undefined, '', '067 123 45 67', '+0123', 'tel:+48500100200']) {
      expect(whatsappShareUrl(content, phone).startsWith('https://wa.me/?text=')).toBe(true);
    }
    expect(phoneDigits('+48500100200')).toBe('48500100200');
  });

  it('forwards text and link through Viber and never cuts the link', () => {
    const link = viberShareUrl(content);
    expect(link.startsWith('viber://forward?text=')).toBe(true);
    expect(param(link, 'text')).toBe(`${text}\n${url}`);

    const long = param(viberShareUrl({ url, text: 'дуже довге слово '.repeat(40) }), 'text')!;
    expect(long.length).toBeLessThanOrEqual(VIBER_TEXT_LIMIT);
    expect(long.endsWith(`…\n${url}`)).toBe(true);
  });

  it('gives navigator.share the parts it wants', () => {
    expect(sharePayload(content, 'Запрошення')).toEqual({ title: 'Запрошення', text, url });
    expect(channelLinks(content, 'T', '+48500100200').copy).toBe(`${text}\n${url}`);
  });

  it('survives broken surrogates and cuts between characters', () => {
    expect(() => telegramShareUrl({ url, text: 'half \ud83d' })).not.toThrow();
    const cut = clipText('🌿'.repeat(20), 10);
    expect(() => encodeURIComponent(cut)).not.toThrow();
    expect(cut.length).toBeLessThanOrEqual(10);
  });
});

describe('message text', () => {
  const templates = {
    invitation: '{partner1}+{partner2} {date}',
    invitationDeadline: '{partner1}+{partner2} {date} → {deadline}',
    reminder: 'R {date}',
    reminderDeadline: 'R {date} → {deadline}',
  };
  const facts = {
    partner1Name: 'Олена {date}',
    partner2Name: 'Тарас',
    weddingDate: '2030-06-15',
    deadline: null,
  };

  it('picks the template by purpose and deadline and fills names once', () => {
    expect(shareText(templates, 'invitation', facts, 'uk')).toBe(
      `Олена {date}+Тарас ${formatDay('2030-06-15', 'uk')}`,
    );
    expect(shareText(templates, 'reminder', { ...facts, deadline: '2030-05-01' }, 'en')).toBe(
      'R 15 June 2030 → 1 May 2030',
    );
  });

  it('writes dates in the language of the recipient', () => {
    expect(formatDay('2030-06-15', 'uk')).toContain('червня');
    expect(formatDay('2030-06-15', 'pl')).toContain('czerwca');
  });
});

describe('mail hours', () => {
  const zone = 'Europe/Kyiv';
  const at = (date: string, time: string) => resolveLocal(date, time, zone);

  it('keeps notices between 10 and 21 wedding time, across DST', () => {
    for (const date of ['2030-03-30', '2030-03-31', '2030-10-27']) {
      expect(isMailDaytime(at(date, '09:59'), zone)).toBe(false);
      expect(isMailDaytime(at(date, '10:00'), zone)).toBe(true);
      expect(isMailDaytime(at(date, '21:00'), zone)).toBe(false);
    }
  });

  it('names the digest slot by local time', () => {
    const slot = (date: string, time: string, frequency: 'daily' | 'few_hours' = 'daily') =>
      digestSlot(at(date, time), zone, frequency)?.toISOString() ?? null;
    expect(slot('2030-03-30', '08:59')).toBeNull();
    expect(slot('2030-03-30', '15:00')).toBe('2030-03-30T07:00:00.000Z');
    // The clocks jump on the 31st: nine o'clock is an hour earlier in UTC.
    expect(slot('2030-03-31', '09:00')).toBe('2030-03-31T06:00:00.000Z');
    expect(slot('2030-03-31', '16:59', 'few_hours')).toBe('2030-03-31T10:00:00.000Z');
    expect(slot('2030-03-31', '21:30', 'few_hours')).toBe('2030-03-31T18:00:00.000Z');
    expect(slot('2030-03-31', '22:00', 'few_hours')).toBeNull();
  });
});
