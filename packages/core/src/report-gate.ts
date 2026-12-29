/**
 * Decides whether an error report may go to Sentry. Pure: no I/O, no clock of its own and no
 * imports, so the browser bundle can load it and every process shares one set of rules. The
 * caller keeps the state (see report-store.ts) and passes the time in.
 */

export interface ReportChannelLimits {
  /** Reports per window. */
  readonly total: number;
  /** Of `total`, how many may go to kinds already seen; the rest is kept for new kinds. */
  readonly repeats: number;
  /** Reports of one kind per window before the hourly spacing applies. */
  readonly firstPerKind: number;
}

export interface ReportGateLimits {
  /** A window starts with its first report and lasts this long. */
  readonly windowHours: number;
  /** After `firstPerKind`, one more of that kind per this many minutes. */
  readonly perKindEveryMinutes: number;
  /** A kind is new again once it has not been seen for this long. */
  readonly newKindAfterDays: number;
  /** Kinds remembered; the least recently seen goes first. */
  readonly kindsRemembered: number;
  readonly ordinary: ReportChannelLimits;
  readonly alerts: ReportChannelLimits;
}

export interface ReportKindEntry {
  readonly kind: string;
  readonly alert: boolean;
  /** Last decision on this kind, sent or not. */
  readonly seenAt: number;
  readonly sentInWindow: number;
  readonly lastSentAt: number | null;
}

export interface ReportCounts {
  readonly sent: number;
  /** Sent reports of kinds that were not new. */
  readonly repeats: number;
}

export interface ReportGateState {
  readonly v: 1;
  /** Null until the first report. */
  readonly windowStart: number | null;
  readonly ordinary: ReportCounts;
  readonly alerts: ReportCounts;
  /** Least recently seen first. */
  readonly kinds: readonly ReportKindEntry[];
}

export interface ReportEvent {
  /** Error class, code and place; never the message, which may hold personal data. */
  readonly kind: string;
  readonly alert?: boolean;
}

export interface ReportDecision {
  readonly send: boolean;
  readonly state: ReportGateState;
}

/** Longer kinds are cut so a state file stays small whatever the caller passes. */
export const MAX_REPORT_KIND_LENGTH = 200;
/** A file with more entries than this is not ours. */
const MAX_PARSED_KINDS = 10_000;

const HOUR_MS = 3_600_000;
const NO_COUNTS: ReportCounts = { sent: 0, repeats: 0 };

export function initialReportState(): ReportGateState {
  return { v: 1, windowStart: null, ordinary: NO_COUNTS, alerts: NO_COUNTS, kinds: [] };
}

function normalizeKind(kind: string): string {
  return kind.slice(0, MAX_REPORT_KIND_LENGTH) || 'none';
}

/**
 * A clock that went back would leave times in the future. Pulling them to `now` keeps the counts
 * (no new window opens early) and bounds every wait to one window or one spacing from now.
 */
function clampToNow(state: ReportGateState, now: number): ReportGateState {
  const future = (t: number | null) => t !== null && t > now;
  if (
    !future(state.windowStart) &&
    !state.kinds.some((k) => future(k.seenAt) || future(k.lastSentAt))
  )
    return state;
  return {
    ...state,
    windowStart: future(state.windowStart) ? now : state.windowStart,
    kinds: state.kinds.map((k) => ({
      ...k,
      seenAt: Math.min(k.seenAt, now),
      lastSentAt: k.lastSentAt === null ? null : Math.min(k.lastSentAt, now),
    })),
  };
}

function openWindowIfDue(
  state: ReportGateState,
  now: number,
  limits: ReportGateLimits,
): ReportGateState {
  if (state.windowStart !== null && now < state.windowStart + limits.windowHours * HOUR_MS)
    return state;
  return {
    ...state,
    windowStart: now,
    ordinary: NO_COUNTS,
    alerts: NO_COUNTS,
    kinds: state.kinds.map((k) => (k.sentInWindow === 0 ? k : { ...k, sentInWindow: 0 })),
  };
}

export function decideReport(
  state: ReportGateState,
  event: ReportEvent,
  now: number,
  limits: ReportGateLimits,
): ReportDecision {
  const current = openWindowIfDue(clampToNow(state, now), now, limits);
  const kind = normalizeKind(event.kind);
  const alert = event.alert === true;
  const channel = alert ? limits.alerts : limits.ordinary;
  const counts = alert ? current.alerts : current.ordinary;

  const index = current.kinds.findIndex((k) => k.kind === kind && k.alert === alert);
  const entry = index >= 0 ? current.kinds[index] : undefined;
  const isNew = !entry || now - entry.seenAt >= limits.newKindAfterDays * 24 * HOUR_MS;
  const sentInWindow = entry?.sentInWindow ?? 0;
  const lastSentAt = entry?.lastSentAt ?? null;

  const kindAllows =
    sentInWindow < channel.firstPerKind ||
    lastSentAt === null ||
    now - lastSentAt >= limits.perKindEveryMinutes * 60_000;
  const budgetAllows = counts.sent < channel.total && (isNew || counts.repeats < channel.repeats);
  const send = kindAllows && budgetAllows;

  const updated: ReportKindEntry = {
    kind,
    alert,
    seenAt: now,
    sentInWindow: send ? sentInWindow + 1 : sentInWindow,
    lastSentAt: send ? now : lastSentAt,
  };
  const others = index >= 0 ? current.kinds.filter((_, i) => i !== index) : current.kinds;
  const kinds = [...others, updated].slice(-Math.max(1, limits.kindsRemembered));
  const nextCounts = send
    ? { sent: counts.sent + 1, repeats: counts.repeats + (isNew ? 0 : 1) }
    : counts;

  return {
    send,
    state: {
      ...current,
      kinds,
      ordinary: alert ? current.ordinary : nextCounts,
      alerts: alert ? nextCounts : current.alerts,
    },
  };
}

const keyOf = (k: ReportKindEntry) => `${k.alert ? 'a' : 'o'}:${k.kind}`;
const later = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.max(a, b);

/**
 * Joins two views of one budget, taking the stricter value everywhere. A process uses it to add
 * what only it knows (kinds it dropped without writing) to what it read from the shared file.
 */
export function mergeReportStates(a: ReportGateState, b: ReportGateState): ReportGateState {
  const sameWindow = a.windowStart === b.windowStart;
  const newer = (b.windowStart ?? -Infinity) > (a.windowStart ?? -Infinity) ? b : a;
  const maxCounts = (x: ReportCounts, y: ReportCounts): ReportCounts => ({
    sent: Math.max(x.sent, y.sent),
    repeats: Math.max(x.repeats, y.repeats),
  });

  const byKey = new Map<string, ReportKindEntry>();
  for (const k of a.kinds) byKey.set(keyOf(k), k);
  for (const k of b.kinds) {
    const other = byKey.get(keyOf(k));
    byKey.set(keyOf(k), other ? { ...k, seenAt: Math.max(k.seenAt, other.seenAt) } : k);
  }
  const inNewer = new Map(newer.kinds.map((k) => [keyOf(k), k]));
  const inA = new Map(a.kinds.map((k) => [keyOf(k), k]));
  const inB = new Map(b.kinds.map((k) => [keyOf(k), k]));
  const kinds = [...byKey.entries()]
    .map(([key, k]): ReportKindEntry => {
      const x = inA.get(key);
      const y = inB.get(key);
      return {
        ...k,
        sentInWindow: sameWindow
          ? Math.max(x?.sentInWindow ?? 0, y?.sentInWindow ?? 0)
          : (inNewer.get(key)?.sentInWindow ?? 0),
        lastSentAt: later(x?.lastSentAt ?? null, y?.lastSentAt ?? null),
      };
    })
    .sort((x, y) => x.seenAt - y.seenAt);

  return {
    v: 1,
    windowStart: newer.windowStart,
    ordinary: sameWindow ? maxCounts(a.ordinary, b.ordinary) : newer.ordinary,
    alerts: sameWindow ? maxCounts(a.alerts, b.alerts) : newer.alerts,
    kinds,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isCount = isTime;

function parseCounts(value: unknown): ReportCounts | null {
  if (!isRecord(value) || !isCount(value.sent) || !isCount(value.repeats)) return null;
  if (value.repeats > value.sent) return null;
  return { sent: value.sent, repeats: value.repeats };
}

function parseKind(value: unknown): ReportKindEntry | null {
  if (!isRecord(value)) return null;
  const { kind, alert, seenAt, sentInWindow, lastSentAt } = value;
  if (typeof kind !== 'string' || kind.length === 0 || kind.length > MAX_REPORT_KIND_LENGTH)
    return null;
  if (typeof alert !== 'boolean' || !isTime(seenAt) || !isCount(sentInWindow)) return null;
  if (lastSentAt !== null && !isTime(lastSentAt)) return null;
  return { kind, alert, seenAt, sentInWindow, lastSentAt };
}

/** Turns JSON read from outside into a state, or null when it is broken or not ours. */
export function parseReportState(value: unknown): ReportGateState | null {
  if (!isRecord(value) || value.v !== 1) return null;
  const { windowStart } = value;
  if (windowStart !== null && !isTime(windowStart)) return null;
  const ordinary = parseCounts(value.ordinary);
  const alerts = parseCounts(value.alerts);
  if (!ordinary || !alerts) return null;
  if (!Array.isArray(value.kinds) || value.kinds.length > MAX_PARSED_KINDS) return null;
  const kinds: ReportKindEntry[] = [];
  const keys = new Set<string>();
  for (const raw of value.kinds) {
    const entry = parseKind(raw);
    if (!entry || keys.has(keyOf(entry))) return null;
    keys.add(keyOf(entry));
    kinds.push(entry);
  }
  return { v: 1, windowStart, ordinary, alerts, kinds };
}
