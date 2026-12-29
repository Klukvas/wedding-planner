import { LIMITS } from '@wp/config/limits';
import { describe, expect, it } from 'vitest';
import {
  decideReport,
  initialReportState,
  mergeReportStates,
  parseReportState,
  type ReportEvent,
  type ReportGateState,
} from '../src/report-gate.js';

const limits = LIMITS.serverReports;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 1);

/** Feeds events in order and returns what was sent plus the final state. */
function run(events: [ReportEvent, number][], start: ReportGateState = initialReportState()) {
  let state = start;
  const sent: boolean[] = [];
  for (const [event, at] of events) {
    const decision = decideReport(state, event, at, limits);
    sent.push(decision.send);
    state = decision.state;
  }
  return { sent, state };
}

const same = (kind: string, count: number, at: number, step = 0): [ReportEvent, number][] =>
  Array.from({ length: count }, (_, i) => [{ kind }, at + i * step]);
const sentCount = (sent: boolean[]) => sent.filter(Boolean).length;

describe('decideReport', () => {
  it('sends the first two of a kind, then one an hour', () => {
    const { sent } = run([
      ...same('A', 3, T0),
      [{ kind: 'A' }, T0 + HOUR - 1],
      [{ kind: 'A' }, T0 + HOUR],
      [{ kind: 'A' }, T0 + HOUR + 1],
    ]);
    expect(sent).toEqual([true, true, false, false, true, false]);
  });

  it('lets known kinds use only the repeats part and keeps the rest for new kinds', () => {
    // Three kinds in turn every two minutes for six hours: nine repeats go, a new kind still does.
    const flood = run(
      Array.from({ length: 180 }, (_, i): [ReportEvent, number] => [
        { kind: `K${i % 3}` },
        T0 + i * 2 * MIN,
      ]),
    );
    expect(sentCount(flood.sent)).toBe(3 + limits.ordinary.repeats);
    const fresh = run([[{ kind: 'NEW' }, T0 + DAY - 1]], flood.state);
    expect(fresh.sent).toEqual([true]);
    expect(fresh.state.ordinary).toEqual({ sent: 13, repeats: 9 });
  });

  it('stops at the total even for new kinds', () => {
    const { sent } = run(Array.from({ length: 25 }, (_, i) => [{ kind: `K${i}` }, T0 + i]));
    expect(sentCount(sent)).toBe(limits.ordinary.total);
  });

  it('treats a kind seen yesterday as known and one unseen for 7 days as new', () => {
    const base = run([[{ kind: 'OLD' }, T0]]).state;
    expect(run([[{ kind: 'OLD' }, T0 + DAY]], base).state.ordinary).toEqual({
      sent: 1,
      repeats: 1,
    });
    expect(run([[{ kind: 'OLD' }, T0 + 7 * DAY]], base).state.ordinary).toEqual({
      sent: 1,
      repeats: 0,
    });
  });

  it('keeps alerts and ordinary reports apart both ways', () => {
    const errors = run(Array.from({ length: 30 }, (_, i) => [{ kind: `E${i}` }, T0 + i]));
    const alertsAfter = run(
      Array.from({ length: 6 }, (_, i) => [{ kind: `A${i}`, alert: true }, T0 + 100 + i]),
      errors.state,
    );
    expect(alertsAfter.sent).toEqual(Array(6).fill(true));
    const alerts = run(
      Array.from({ length: 10 }, (_, i) => [{ kind: `A${i}`, alert: true }, T0 + i]),
    );
    expect(sentCount(alerts.sent)).toBe(limits.alerts.total);
    expect(run([[{ kind: 'E' }, T0 + 100]], alerts.state).sent).toEqual([true]);
  });

  it('does not let one alert kind crowd out another', () => {
    const flood = run(
      Array.from({ length: 50 }, (_, i) => [{ kind: 'PAY', alert: true }, T0 + (i * HOUR) / 10]),
    );
    // First one, then one an hour, and only the repeats part of the six.
    expect(sentCount(flood.sent)).toBe(1 + limits.alerts.repeats);
    expect(run([[{ kind: 'BACKUP', alert: true }, T0 + 5 * HOUR]], flood.state).sent).toEqual([
      true,
    ]);
  });

  it('opens a new window a day after its first report', () => {
    const full = run(
      Array.from({ length: 18 }, (_, i) => [{ kind: `K${i}` }, T0 + i * HOUR]),
    ).state;
    expect(run([[{ kind: 'X' }, T0 + DAY - 1]], full).sent).toEqual([false]);
    const next = run([[{ kind: 'X' }, T0 + DAY]], full);
    expect(next.sent).toEqual([true]);
    expect(next.state.windowStart).toBe(T0 + DAY);
  });

  it('survives a clock that goes back without an early window or a long block', () => {
    const full = run(Array.from({ length: 18 }, (_, i) => [{ kind: `K${i}` }, T0 + i])).state;
    const back = T0 - 30 * DAY;
    const after = run([[{ kind: 'X' }, back]], full);
    expect(after.sent).toEqual([false]);
    expect(after.state.windowStart).toBe(back);
    expect(run([[{ kind: 'X' }, back + DAY - 1]], after.state).sent).toEqual([false]);
    expect(run([[{ kind: 'X' }, back + DAY]], after.state).sent).toEqual([true]);
    // The hourly spacing waits at most an hour from the new time.
    const kind = run(same('A', 2, T0)).state;
    const spaced = run([[{ kind: 'A' }, T0 - 5 * HOUR]], kind);
    expect(spaced.sent).toEqual([false]);
    expect(run([[{ kind: 'A' }, T0 - 4 * HOUR]], spaced.state).sent).toEqual([true]);
  });

  it('remembers a bounded number of kinds, least recently seen out first', () => {
    const many = run(Array.from({ length: 250 }, (_, i) => [{ kind: `K${i}` }, T0 + i])).state;
    expect(many.kinds).toHaveLength(limits.kindsRemembered);
    expect(many.kinds[0]!.kind).toBe('K50');
    const long = run([[{ kind: 'x'.repeat(5000) }, T0]]).state;
    expect(long.kinds[0]!.kind.length).toBeLessThanOrEqual(200);
  });

  it('leaves the state passed in unchanged', () => {
    const state = run(same('A', 2, T0)).state;
    const copy = structuredClone(state);
    decideReport(state, { kind: 'A' }, T0 + 2 * DAY, limits);
    decideReport(state, { kind: 'B', alert: true }, T0 - DAY, limits);
    expect(state).toEqual(copy);
  });

  it('keeps 10,000 reports in a day within the budget', () => {
    const events = Array.from({ length: 10_000 }, (_, i): [ReportEvent, number] => [
      { kind: `K${(i * 7919) % 300}`, alert: i % 50 === 0 },
      T0 + Math.floor((i * DAY) / 10_000),
    ]);
    const { sent, state } = run(events);
    expect(sentCount(sent)).toBeLessThanOrEqual(limits.ordinary.total + limits.alerts.total);
    expect(state.ordinary.sent).toBeLessThanOrEqual(limits.ordinary.total);
    expect(state.alerts.sent).toBeLessThanOrEqual(limits.alerts.total);
  });
});

describe('mergeReportStates', () => {
  it('takes the stricter value of two views of one window', () => {
    const a = run(same('A', 2, T0)).state;
    const b = run([...same('A', 1, T0), [{ kind: 'B' }, T0 + 5]]).state;
    const merged = mergeReportStates(a, b);
    expect(merged.ordinary).toEqual({ sent: 2, repeats: 1 });
    expect(merged.kinds.map((k) => [k.kind, k.sentInWindow])).toEqual([
      ['A', 2],
      ['B', 1],
    ]);
  });
});

describe('parseReportState', () => {
  it('accepts its own output and refuses broken or foreign content', () => {
    const state = run(same('A', 2, T0)).state;
    expect(parseReportState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    for (const foreign of [
      null,
      'x',
      [],
      { hello: 1 },
      { ...state, v: 2 },
      { ...state, windowStart: -1 },
      { ...state, ordinary: { sent: 1, repeats: 2 } },
      { ...state, kinds: [{ kind: 'A' }] },
      { ...state, kinds: [...state.kinds, ...state.kinds] },
    ])
      expect(parseReportState(foreign)).toBeNull();
  });
});

describe('server report limits', () => {
  it('keep the worst month for stand and production under 5,000 events', () => {
    const { ordinary, alerts } = LIMITS.serverReports;
    const day = ordinary.total * 4 + alerts.total * 3 + LIMITS.browserReportsPerDay;
    expect(day * (32 + 8)).toBeLessThanOrEqual(5_000);
    expect(ordinary.repeats * 2).toBeLessThanOrEqual(ordinary.total);
  });
});
