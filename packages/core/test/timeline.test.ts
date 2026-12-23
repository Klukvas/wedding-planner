import { describe, expect, it } from 'vitest';
import {
  minuteOf,
  overlaps,
  reorder,
  shiftFrom,
  sortSchedule,
  timeOfMinute,
  type ScheduledItem,
  defaultDayOffset,
} from '../src/timeline/index.js';

const item = (
  id: string,
  startTime: string,
  durationMin: number | null = 30,
  dayOffset = 0,
  sortOrder = 0,
): ScheduledItem => ({ id, startTime, durationMin, dayOffset, sortOrder });

const day = [
  item('ceremony', '14:00', 45),
  item('photos', '15:00', 60),
  item('dinner', '16:30', 120),
  item('cake', '00:30', 30, 1),
];

describe('schedule', () => {
  it('keeps an item after midnight behind the evening', () => {
    expect(sortSchedule(day).map((i) => i.id)).toEqual(['ceremony', 'photos', 'dinner', 'cake']);
    expect(timeOfMinute(minuteOf(day[3]!))).toEqual({ startTime: '00:30', dayOffset: 1 });
  });

  it('reports items that run at the same time', () => {
    const list = [...day, item('speech', '17:00', null)];
    expect(overlaps(list).map(([a, b]) => `${a.id}+${b.id}`)).toEqual(['dinner+speech']);
    expect(overlaps(day)).toEqual([]);
  });

  it('shifts an item and everything after it, over midnight', () => {
    expect(shiftFrom(day, 'dinner', 8 * 60)).toEqual([
      { id: 'dinner', startTime: '00:30', dayOffset: 1, sortOrder: 0 },
      { id: 'cake', startTime: '08:30', dayOffset: 1, sortOrder: 0 },
    ]);
    expect(shiftFrom(day, 'ceremony', -15 * 60)).toBeNull();
    expect(shiftFrom(day, 'missing', 10)).toBeNull();
  });

  it('reorders items keeping the pauses between positions', () => {
    const changes = reorder(day, ['ceremony', 'dinner', 'photos', 'cake'])!;
    expect(changes.map((c) => `${c.id} ${c.startTime}/${c.dayOffset}`)).toEqual([
      'ceremony 14:00/0',
      // 15 minutes of pause after the ceremony, then 30 after the next item.
      'dinner 15:00/0',
      'photos 17:30/0',
      'cake 00:30/1',
    ]);
    expect(changes.map((c) => c.sortOrder)).toEqual([0, 1, 2, 3]);
    expect(reorder(day, ['cake'])).toBeNull();
    expect(reorder(day, ['cake', 'cake', 'photos', 'dinner'])).toBeNull();
  });

  it('never starts an item before the one ahead of it when overlapping items swap', () => {
    const list = [item('a', '10:00', 60), item('b', '10:10', 5), item('c', '12:00', 30)];
    const times = (order: string[]) =>
      reorder(list, order)!.map((c) => `${c.id} ${c.startTime}/${c.dayOffset}`);
    expect(times(['b', 'a', 'c'])).toEqual(['b 10:00/0', 'a 10:00/0', 'c 12:45/0']);
    // The order it already has stays as it is, overlap included.
    expect(times(['a', 'b', 'c'])).toEqual(['a 10:00/0', 'b 10:10/0', 'c 12:00/0']);
  });
});

describe('day a new item falls on', () => {
  it('is the night after the event for a small hour before its start', () => {
    expect(defaultDayOffset('01:00', '16:00')).toBe(1);
    expect(defaultDayOffset('00:30', '23:30')).toBe(1);
  });

  it('is the event day for preparations in the morning and for later times', () => {
    expect(defaultDayOffset('09:00', '14:00')).toBe(0);
    expect(defaultDayOffset('17:00', '16:00')).toBe(0);
    expect(defaultDayOffset('05:00', '04:00')).toBe(0);
    expect(defaultDayOffset('', '16:00')).toBe(0);
  });
});
