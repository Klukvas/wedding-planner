/**
 * The web server's bound on its own error reports (budget `web`) and the log line for dropped
 * browser reports. It needs neither the API nor Redis nor the database, because it has to hold
 * exactly while they are down and every render fails. Server code only.
 */
import { LIMITS } from '@wp/config/limits';
import { reportFallbackDir, reportStateDir } from '@wp/config/runtime';
import {
  decideReport,
  initialReportState,
  type ReportGateLimits,
  type ReportGateState,
} from '@wp/core/report-gate';
import type { ReportGate } from '@wp/core/report-store';

/** The web server raises no operator alerts, so that channel gets nothing. */
export const WEB_REPORT_LIMITS: ReportGateLimits = {
  ...LIMITS.serverReports,
  alerts: { total: 0, repeats: 0, firstPerKind: 0 },
};

export type BrowserDropReason = 'cap' | 'unavailable';

const DROP_REASONS: Record<BrowserDropReason, string> = {
  cap: 'daily cap used up',
  unavailable: 'API unavailable',
};

interface Shared {
  gate?: Promise<ReportGate>;
  browserDropLoggedAt: Partial<Record<BrowserDropReason, number>>;
}

// Next may load instrumentation and route handlers as separate copies of this module; on
// globalThis they still share one count, so neither copy hands out a budget of its own.
const KEY = Symbol.for('wp.reportGate');
const shared = (): Shared => {
  const root = globalThis as typeof globalThis & { [KEY]?: Shared };
  return (root[KEY] ??= { browserDropLoggedAt: {} });
};

const print = (line: string) => {
  try {
    console.warn(line);
  } catch {
    // Logging must never become a second failure.
  }
};
const printError = (line: string) => {
  try {
    console.error(line);
  } catch {
    // Logging must never become a second failure.
  }
};
// The file store adds the budget name itself.
const warn = (line: string) => print(`[web] ${line}`);

/** Without Node (Edge) the bound lives in memory: still a bound, only not across restarts. */
function memoryGate(limits: ReportGateLimits): ReportGate {
  let state: ReportGateState = initialReportState();
  const loggedAt = new Map<string, number>();
  return {
    shouldSend({ kind, alert }) {
      try {
        const now = Date.now();
        const decision = decideReport(state, { kind, alert }, now, limits);
        state = decision.state;
        if (!decision.send) {
          const last = loggedAt.get(kind);
          if (last === undefined || now - last >= 3_600_000) {
            if (loggedAt.size >= 1_000) loggedAt.clear();
            loggedAt.set(kind, now);
            warn(`Error report not sent (cap): ${kind}`);
          }
        }
        return decision.send;
      } catch {
        return false;
      }
    },
  };
}

async function createGate(): Promise<ReportGate> {
  // A positive check, so the Edge build drops the Node-only store and its imports.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const [{ createReportGate }, { tmpdir }] = await Promise.all([
        import('@wp/core/report-store'),
        import('node:os'),
      ]);
      return createReportGate({
        directory: reportStateDir(process.env, tmpdir(), process.pid),
        fallbackDirectory: reportFallbackDir(process.env, tmpdir(), process.pid),
        budget: 'web',
        limits: WEB_REPORT_LIMITS,
        log: print,
        logError: printError,
      });
    } catch {
      warn('Error report cap: state file store unavailable, keeping the cap in memory only');
    }
  }
  return memoryGate(WEB_REPORT_LIMITS);
}

/** True when a web-server error report of this kind may go out. Never throws. */
export async function allowServerReport(kind: string): Promise<boolean> {
  try {
    const state = shared();
    state.gate ??= createGate();
    return (await state.gate).shouldSend({ kind });
  } catch {
    return false;
  }
}

/**
 * One warn line per reason and minute for a dropped browser report: the reason only, because
 * nothing in a stranger's report is ours to log. Never touches the `web` budget.
 */
export function logBrowserDrop(reason: BrowserDropReason, now = Date.now()): void {
  try {
    const { browserDropLoggedAt } = shared();
    const last = browserDropLoggedAt[reason];
    if (last !== undefined && now >= last && now - last < 60_000) return;
    browserDropLoggedAt[reason] = now;
    warn(`Browser error report not sent: ${DROP_REASONS[reason]}`);
  } catch {
    // Logging must never become a second failure.
  }
}
