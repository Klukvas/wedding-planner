/**
 * Keeps the error report gate of one budget in a small file, so the bound survives a restart and
 * command line tools that share a budget see each other's counts. Node only, like password.ts:
 * never import it from browser or Edge code.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  decideReport,
  initialReportState,
  MAX_REPORT_KIND_LENGTH,
  mergeReportStates,
  parseReportState,
  type ReportEvent,
  type ReportGateLimits,
  type ReportGateState,
} from './report-gate.js';

/** A fixed list, so a budget name can never become a path of the caller's choosing. */
export const REPORT_BUDGETS = ['api', 'worker', 'web', 'cli'] as const;
export type ReportBudget = (typeof REPORT_BUDGETS)[number];

export interface ReportGateOptions {
  /** Directory that holds one `<budget>.json` per budget. */
  readonly directory: string;
  /**
   * Used when `directory` is not usable, before the cap falls back to memory: a directory under
   * the temp directory, which survives a container restart, so a crash loop keeps one count.
   */
  readonly fallbackDirectory?: string;
  readonly budget: ReportBudget;
  readonly limits: ReportGateLimits;
  /** Receives one line per logged drop, without the message or any address. */
  readonly log: (line: string) => void;
  /** Receives the line saying which directory the cap uses when it has to move; `log` if absent. */
  readonly logError?: (line: string) => void;
  readonly now?: () => number;
}

export interface ReportGateInput extends ReportEvent {
  /** Text of a dropped operator alert, logged with the drop; ids only, written by us. */
  readonly alertText?: string;
}

export interface ReportGate {
  /** True when the report may go out. Never throws. */
  shouldSend(input: ReportGateInput): boolean;
}

const HOUR_MS = 3_600_000;
// Not defined on Windows, where the open simply follows links as before.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

/**
 * Why a directory cannot hold the state, or null when it can. A temp directory on a shared machine
 * may already hold a link or a directory of another user, who could then read or swap the file.
 */
function unusable(directory: string): string | null {
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(directory);
    if (stat.isSymbolicLink()) return 'a link';
    if (!stat.isDirectory()) return 'not a directory';
    const uid = process.getuid?.();
    if (uid !== undefined && stat.uid !== uid) return 'owned by another user';
    if ((stat.mode & 0o022) !== 0) return 'writable by others';
    return null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? 'error';
  }
}
/**
 * Kinds whose drops are being counted for the log; old ones go first. Well above the kinds the
 * gate remembers, so a flood of many kinds still logs each one at most once an hour.
 */
const DROP_LOG_KINDS = 1_000;

export function createReportGate(options: ReportGateOptions): ReportGate {
  const { budget, limits } = options;
  const now = options.now ?? Date.now;
  const say = (write: (line: string) => void) => (line: string) => {
    try {
      write(`[${budget}] ${line}`);
    } catch {
      // A broken logger must not take error reporting down with it.
    }
  };
  const log = say(options.log);
  const logError = say(options.logError ?? options.log);

  const valid = (REPORT_BUDGETS as readonly string[]).includes(budget);
  // The main directory, then the fallback; the same directory twice is tried once.
  const places = [options.directory, options.fallbackDirectory].filter(
    (dir, i, all): dir is string =>
      typeof dir === 'string' && all.findIndex((d) => d && resolve(d) === resolve(dir)) === i,
  );
  let place = valid ? 0 : places.length;
  let file: string | null = null;
  // Moves on to the next usable place, saying once for each case which one it is. The log never
  // names the directory: REPORT_STATE_DIR is free text and a temp path may hold a user name.
  const moveOn = (reason: string) => {
    const which = place === 0 ? 'state directory' : 'fallback state directory';
    let why = reason;
    for (place += 1; place < places.length; place += 1) {
      const fault = unusable(places[place]!);
      if (fault === null) {
        file = join(places[place]!, `${budget}.json`);
        logError(`Error report cap: ${which} not usable (${why}), using the fallback`);
        return;
      }
      why = `${why}; fallback ${fault}`;
    }
    file = null;
    logError(`Error report cap: ${which} not usable (${why}), keeping the cap in memory only`);
  };
  if (!valid) {
    logError(
      `Error report cap: unknown budget "${String(budget).slice(0, 20)}", keeping the cap in memory only`,
    );
  } else {
    const why = unusable(places[0]!);
    if (why === null) file = join(places[0]!, `${budget}.json`);
    else moveOn(why);
  }

  // O_NOFOLLOW: a link planted in place of the file is never read through.
  const read = (): ReportGateState | null => {
    if (!file) return null;
    let fd: number | undefined;
    try {
      fd = openSync(file, constants.O_RDONLY | NO_FOLLOW);
      return parseReportState(JSON.parse(readFileSync(fd, 'utf8')));
    } catch {
      return null;
    } finally {
      try {
        if (fd !== undefined) closeSync(fd);
      } catch {
        // Nothing left to release.
      }
    }
  };

  // Temp file with a unique name and rename: a reader never sees half a file, and two
  // processes writing at once cannot interleave. `wx` never opens an existing file or link, and
  // rename replaces a link rather than writing through it. False when the place failed.
  const write = (state: ReportGateState): boolean => {
    if (!file) return true;
    // Checked again on each send (a few a day): a temp cleaner may have removed the directory,
    // and what takes its place must not be a link.
    const fault = unusable(dirname(file));
    if (fault !== null) {
      moveOn(fault);
      return false;
    }
    const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
      renameSync(temp, file);
      return true;
    } catch (error) {
      try {
        unlinkSync(temp);
      } catch {
        // Nothing was created.
      }
      moveOn(`not writable, ${(error as NodeJS.ErrnoException).code ?? 'error'}`);
      return false;
    }
  };

  // Missing, broken or foreign content: start fresh.
  let memory = read() ?? initialReportState();

  let failed = false;
  const drops = new Map<string, { loggedAt: number; since: number }>();
  const logDrop = (input: ReportGateInput, at: number) => {
    const alert = input.alert === true;
    const kind = input.kind.slice(0, MAX_REPORT_KIND_LENGTH);
    const key = `${alert ? 'a' : 'o'}:${kind}`;
    const seen = drops.get(key);
    if (seen && at >= seen.loggedAt && at - seen.loggedAt < HOUR_MS) {
      seen.since += 1;
      return;
    }
    drops.delete(key);
    if (drops.size >= DROP_LOG_KINDS) drops.delete(drops.keys().next().value as string);
    drops.set(key, { loggedAt: at, since: 0 });
    const more = seen && seen.since > 0 ? `, ${seen.since} more dropped since the last line` : '';
    const text = alert && input.alertText ? `: ${input.alertText}` : '';
    log(`${alert ? 'Operator alert' : 'Error report'} not sent (cap): ${kind}${more}${text}`);
  };

  return {
    shouldSend(input) {
      try {
        const at = now();
        const event: ReportEvent = { kind: input.kind, alert: input.alert === true };
        const quick = decideReport(memory, event, at, limits);
        if (!quick.send) {
          // Drops stay in memory: a flood must not turn into a disk write per error.
          memory = quick.state;
          logDrop(input, at);
          return false;
        }
        // Another process with this budget may have sent meanwhile, so decide again on the file,
        // adding the kinds this process saw without writing. When a place fails, the next one
        // decides again on its own file: after a restart it holds the count of the last run.
        for (;;) {
          const stored = read();
          const decision = stored
            ? decideReport(mergeReportStates(stored, memory), event, at, limits)
            : quick;
          if (!decision.send) {
            memory = decision.state;
            logDrop(input, at);
            return false;
          }
          // Written before the report leaves, because a crash may follow at once.
          if (write(decision.state)) {
            memory = decision.state;
            return true;
          }
        }
      } catch {
        // A fault in the gate itself drops the report rather than lifting the bound.
        if (!failed) log('Error report cap failed, dropping reports');
        failed = true;
        return false;
      }
    },
  };
}
