import { describe, expect, it } from 'vitest';
import { freshEntries } from '../src/components/feed/model';
import { languageChoices } from '../src/components/guests/model';
import { awaitsLetter, type ReminderRow } from '../src/components/send/model';
import { ApiError } from '../src/lib/api/error';
import { feedHead, keepAsking } from '../src/lib/query/live';

const seqs = (...list: number[]) => list.map((seq) => ({ seq }));

describe('following the change feed', () => {
  it('knows the newest change, and an empty feed from no reply yet', () => {
    expect(feedHead(undefined)).toBeUndefined();
    expect(feedHead({ entries: [] })).toBe(0);
  });

  it('stops asking after a refusal, not after a lost connection', () => {
    expect(keepAsking(null)).toBe(true);
    expect(keepAsking(new ApiError('network', 0))).toBe(true);
    expect(keepAsking(new ApiError('forbidden', 403))).toBe(false);
  });

  it('marks what arrived while the page was open as new', () => {
    expect([...freshEntries(seqs(5, 4, 3, 2), { unread: 1, head: 4 })]).toEqual([5, 4]);
    expect([...freshEntries(seqs(5, 4), { unread: 0, head: 5 })]).toEqual([]);
  });
});

describe('reminder list after an e-mail to many', () => {
  const row = (householdId: string, reason: ReminderRow['reason']) =>
    ({ householdId, reason }) as ReminderRow;

  it('is read again until every letter has left or failed', () => {
    expect(awaitsLetter([row('a', 'not_emailed')], ['a'])).toBe(true);
    expect(awaitsLetter([row('a', 'email_failed'), row('b', 'no_email')], ['a'])).toBe(false);
  });
});

describe('household languages on offer', () => {
  it('are the enabled ones and the one the household already has', () => {
    expect(languageChoices(['uk'])).toEqual(['uk']);
    expect(languageChoices(['uk'], 'pl')).toEqual(['uk', 'pl']);
  });
});
