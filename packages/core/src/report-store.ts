/**
 * Keeps the error report gate of one budget in a small file, so the bound survives a restart and
 * command line tools that share a budget see each other's counts. Node only, like password.ts:
 * never import it from browser or Edge code.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
  readonly budget: ReportBudget;
  readonly limits: ReportGateLimits;
  /** Receives one line per logged drop, without the message or any address. */
  readonly log: (line: string) => void;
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
/**
 * Kinds whose drops are being counted for the log; old ones go first. Well above the kinds the
 * gate remembers, so a flood of many kinds still logs each one at most once an hour.
 */
const DROP_LOG_KINDS = 1_000;

export function createReportGate(options: ReportGateOptions): ReportGate {
  const { directory, budget, limits } = options;
  const now = options.now ?? Date.now;
  const log = (line: string) => {
    try {
      options.log(`[${budget}] ${line}`);
    } catch {
      // A broken logger must not take error reporting down with it.
    }
  };

  const valid = (REPORT_BUDGETS as readonly string[]).includes(budget);
  const file = valid ? join(directory, `${budget}.json`) : null;
  let memoryOnly = false;
  const goMemoryOnly = (reason: string) => {
    if (memoryOnly) return;
    memoryOnly = true;
    log(`Error report cap: ${reason}, keeping the cap in memory only`);
  };

  const read = (): ReportGateState | null => {
    if (!file) return null;
    try {
      return parseReportState(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      return null;
    }
  };

  // Temp file with a unique name and rename: a reader never sees half a file, and two
  // processes writing at once cannot interleave.
  const write = (state: ReportGateState): void => {
    if (!file || memoryOnly) return;
    const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
      renameSync(temp, file);
    } catch (error) {
      try {
        unlinkSync(temp);
      } catch {
        // Nothing was created.
      }
      goMemoryOnly(`state file not writable (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    }
  };

  if (!valid) goMemoryOnly(`unknown budget "${String(budget).slice(0, 20)}"`);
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
        // adding the kinds this process saw without writing.
        const stored = memoryOnly ? null : read();
        const decision = stored
          ? decideReport(mergeReportStates(stored, memory), event, at, limits)
          : quick;
        memory = decision.state;
        if (!decision.send) {
          logDrop(input, at);
          return false;
        }
        // Written before the report leaves, because a crash may follow at once.
        write(memory);
        return true;
      } catch {
        // A fault in the gate itself drops the report rather than lifting the bound.
        if (!failed) log('Error report cap failed, dropping reports');
        failed = true;
        return false;
      }
    },
  };
}
