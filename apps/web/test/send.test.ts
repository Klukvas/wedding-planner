import type { SendRowDto } from '@wp/core/contracts/delivery';
import type { FeedEntryDto } from '@wp/core/contracts/rsvp';
import { channelLinks } from '@wp/core/delivery';
import { describe, expect, it } from 'vitest';
import { filterFeed } from '../src/components/feed/model';
import { describeChanges } from '../src/components/overview/changes';
import {
  canEmail,
  chunk,
  matchesFilter,
  sendQueue,
  skippedByReason,
  stageOf,
  withOwnText,
} from '../src/components/send/model';

const url = 'https://example.test/i/token';
const row = (over: Partial<SendRowDto> = {}): SendRowDto => ({
  householdId: 'h1',
  name: 'Ковалі',
  guestNames: ['Олена Коваль'],
  preferredLocale: null,
  locale: 'uk',
  linkStatus: 'active',
  sentAt: null,
  firstOpenedAt: null,
  lastOpenedAt: null,
  respondedAt: null,
  phoneE164: '+380671234567',
  email: 'family@example.test',
  emailOptedOut: false,
  emailStatus: null,
  lastDelivery: null,
  url,
  text: 'Запрошуємо',
  links: channelLinks({ url, text: 'Запрошуємо' }, 'Запрошення'),
  ...over,
});

describe('send board rules', () => {
  const at = '2027-01-01T10:00:00.000Z';

  it('names the furthest stage while the filters stay cumulative, as the counts are', () => {
    const answered = row({ sentAt: at, firstOpenedAt: at, respondedAt: at });
    expect(stageOf(answered)).toBe('answered');
    expect(matchesFilter(answered, 'sent')).toBe(true);
    expect(matchesFilter(answered, 'opened')).toBe(true);
    expect(matchesFilter(answered, 'not_sent')).toBe(false);
    expect(stageOf(row({ linkStatus: 'revoked', sentAt: at }))).toBe('revoked');
  });

  it('queues only unsent families whose link was not withdrawn', () => {
    const rows = [
      row(),
      row({ householdId: 'h2', sentAt: at }),
      row({ householdId: 'h3', linkStatus: 'revoked' }),
      row({ householdId: 'h4', linkStatus: 'none' }),
    ];
    expect(sendQueue(rows)).toEqual(['h1', 'h4']);
    expect(canEmail(row({ emailOptedOut: true }))).toBe(false);
  });

  it('puts the own message into every channel and leaves the row alone without one', () => {
    const own = withOwnText(row(), '  Чекаємо на вас  ');
    expect(own.text).toBe('Чекаємо на вас');
    expect(own.links?.copy).toBe(`Чекаємо на вас\n${url}`);
    expect(own.links?.whatsapp).toContain('wa.me/380671234567');
    const same = row();
    expect(withOwnText(same, '   ')).toBe(same);
  });

  it('splits bulk e-mail into requests and groups what was skipped', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(
      skippedByReason([{ reason: 'no_email' }, { reason: 'answered' }, { reason: 'no_email' }]),
    ).toEqual([
      ['no_email', 2],
      ['answered', 1],
    ]);
  });
});

describe('change feed', () => {
  const entry = (over: Partial<FeedEntryDto>): FeedEntryDto => ({
    seq: 1,
    createdAt: '2027-01-01T10:00:00.000Z',
    actorType: 'guest',
    householdId: 'h1',
    householdName: 'Ковалі',
    changes: [
      {
        guestId: 'a',
        guestName: 'Олена',
        eventId: null,
        field: 'transfer',
        from: null,
        to: 'true',
      },
      { guestId: null, guestName: null, eventId: null, field: 'message', from: null, to: 'x' },
    ],
    ...over,
  });
  const entries = [entry({}), entry({ seq: 2, actorType: 'user', householdName: 'Бондарі' })];
  const all = { author: 'all', topic: 'all', search: '' } as const;

  it('filters by author, topic and name', () => {
    expect(filterFeed(entries, { ...all, author: 'team' }).map((e) => e.seq)).toEqual([2]);
    expect(filterFeed(entries, { ...all, search: 'олен' })).toHaveLength(2);
    expect(filterFeed(entries, { ...all, search: 'бонд' }).map((e) => e.seq)).toEqual([2]);
    expect(filterFeed(entries, { ...all, topic: 'message' })[0]?.changes).toHaveLength(1);
    expect(filterFeed(entries, { ...all, topic: 'replies' })).toEqual([]);
  });

  it('tells a removed companion apart from a new one', () => {
    const removed = entry({
      changes: [
        {
          guestId: 'p',
          guestName: 'Марко',
          eventId: null,
          field: 'plusOne',
          from: 'Марко',
          to: null,
        },
      ],
    });
    const lines = describeChanges(removed, (key, values) => `${key}:${values?.name ?? ''}`, {
      event: () => undefined,
      dish: () => undefined,
    });
    expect(lines).toEqual(['plusOneRemoved:Марко']);
  });
});
