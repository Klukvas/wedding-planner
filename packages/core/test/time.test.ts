import { describe, expect, it } from 'vitest';
import {
  dueReminder,
  endOfLocalDay,
  isArchived,
  isDeadlinePassed,
  isFinderOpen,
  isLocalDate,
  reminderSchedule,
  resolveLocal,
  retentionPurgeDate,
  zoneLabel,
} from '../src/time.js';

const iso = (date: Date) => date.toISOString();

describe.each(['Europe/Kyiv', 'Europe/Warsaw'])('DST in %s', (zone) => {
  // Kyiv jumps at 03:00 local, Warsaw at 02:00; both are one hour apart all year.
  const kyiv = zone === 'Europe/Kyiv';
  const gap = kyiv ? '03:30' : '02:30';
  const winter = kyiv ? 2 : 1;
  const utc = (day: string, hour: number, minute = 30) =>
    `${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;

  it('moves a skipped time forward', () => {
    expect(iso(resolveLocal('2027-03-28', gap, zone))).toBe(utc('2027-03-28', 1));
  });

  it('takes the first occurrence of a repeated time', () => {
    expect(iso(resolveLocal('2027-10-31', gap, zone))).toBe(utc('2027-10-31', 0));
  });

  it('ends a deadline day at local midnight on both sides of the change', () => {
    expect(iso(endOfLocalDay('2027-03-27', zone))).toBe(
      new Date(Date.UTC(2027, 2, 27, 24 - winter) - 1).toISOString(),
    );
    expect(iso(endOfLocalDay('2027-03-28', zone))).toBe(
      new Date(Date.UTC(2027, 2, 28, 24 - winter - 1) - 1).toISOString(),
    );
  });

  it('gives a 25 hour day in autumn', () => {
    const length =
      endOfLocalDay('2027-10-31', zone).getTime() - endOfLocalDay('2027-10-30', zone).getTime();
    expect(length).toBe(25 * 3_600_000);
  });

  it('sends reminders at 10:00 local even when the offset changes between them', () => {
    const [first, second] = reminderSchedule('2027-04-05', zone);
    expect(first).toMatchObject({ daysBefore: 14, date: '2027-03-22' });
    expect(iso(first!.at)).toBe(utc('2027-03-22', 10 - winter, 0));
    expect(second).toMatchObject({ daysBefore: 3, date: '2027-04-02' });
    expect(iso(second!.at)).toBe(utc('2027-04-02', 10 - winter - 1, 0));
  });
});

describe('deadlines and windows', () => {
  it('includes the whole deadline day', () => {
    const last = new Date('2027-05-10T20:59:59.000Z');
    expect(isDeadlinePassed('2027-05-10', 'Europe/Kyiv', last)).toBe(false);
    expect(isDeadlinePassed('2027-05-10', 'Europe/Kyiv', new Date('2027-05-10T21:00:00Z'))).toBe(
      true,
    );
    expect(isDeadlinePassed(null, 'Europe/Kyiv', last)).toBe(false);
  });

  const due = (setAt: string, sentAt: string | null, now: string) =>
    dueReminder(
      '2027-05-10',
      'Europe/Kyiv',
      new Date(setAt),
      sentAt ? new Date(sentAt) : null,
      new Date(now),
    )?.daysBefore ?? null;

  it('returns only the latest reminder reached, never a backlog', () => {
    const setAt = '2027-01-01T00:00:00Z';
    expect(due(setAt, null, '2027-04-27T07:00:00Z')).toBe(14);
    expect(due(setAt, null, '2027-05-07T07:00:00Z')).toBe(3);
    expect(due(setAt, null, '2027-04-01T00:00:00Z')).toBeNull();
    expect(due(setAt, null, '2027-05-11T07:00:00Z')).toBeNull();
  });

  it('skips a threshold that passed before the deadline was set or the invitation sent', () => {
    const early = '2027-01-01T00:00:00Z';
    const late = '2027-04-30T09:00:00Z';
    expect(due(late, null, '2027-05-01T00:00:00Z')).toBeNull();
    expect(due(early, late, '2027-05-01T00:00:00Z')).toBeNull();
    expect(due(late, early, '2027-05-01T00:00:00Z')).toBeNull();
    expect(due(early, late, '2027-05-07T07:00:00Z')).toBe(3);
  });

  it('archives 31 days after the date in wedding time', () => {
    expect(isArchived('2027-06-12', 'Europe/Kyiv', new Date('2027-07-12T20:00:00Z'))).toBe(false);
    expect(isArchived('2027-06-12', 'Europe/Kyiv', new Date('2027-07-12T21:00:00Z'))).toBe(true);
  });

  it('opens the finder from the day before to two days after any event', () => {
    const open = (at: string) => isFinderOpen(['2027-06-12'], 'Europe/Warsaw', new Date(at));
    expect(open('2027-06-10T12:00:00Z')).toBe(false);
    expect(open('2027-06-11T12:00:00Z')).toBe(true);
    expect(open('2027-06-14T12:00:00Z')).toBe(true);
    expect(open('2027-06-15T12:00:00Z')).toBe(false);
  });

  it('validates calendar dates and counts retention months', () => {
    expect(isLocalDate('2027-02-29')).toBe(false);
    expect(isLocalDate('2028-02-29')).toBe(true);
    expect(retentionPurgeDate('2027-08-31')).toBe('2028-02-29');
  });
});

describe('zone label', () => {
  const summer = new Date('2027-07-15T12:00:00Z');
  const winter = new Date('2027-01-15T12:00:00Z');

  it('is an offset, never a zone abbreviation', () => {
    expect(zoneLabel(summer, 'Europe/Kyiv')).toBe('GMT+3');
    expect(zoneLabel(winter, 'Europe/Warsaw')).toBe('GMT+1');
    expect(zoneLabel(summer, 'America/New_York')).toBe('GMT-4');
    expect(zoneLabel(winter, 'Europe/London')).toBe('GMT+0');
    expect(zoneLabel(winter, 'Asia/Kolkata')).toBe('GMT+5:30');
  });
});
