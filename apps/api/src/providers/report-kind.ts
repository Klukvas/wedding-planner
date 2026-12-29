import type { ReportGateInput } from '@wp/core/report-store';
import { describeError, stackBody } from '../common/safe-error.js';

/** `at fn (file:1:2)`, `at file:1:2` or `at async fn (file:1:2)`. */
const FRAME = /^\s*at (?:(?:async |new )?(.+?) \()?(.+?):(\d+):\d+\)?$/;
// Our code lives under apps/api and packages; the rest is a dependency or Node itself.
const OWN_FILE = /(?:^|\/)((?:apps\/api|packages)\/.+)$/;
// The billing helper raises every payment alert, so its frames would make them one kind.
const ALERT_HELPERS = /(?:^|\/)apps\/api\/(?:src|dist)\/modules\/billing\/alerts\.[jt]s$/;
const MAX_PART = 120;

/** A thrown value from a dependency may carry any class name; only a short identifier stays. */
function safeName(value: string, fallback: string): string {
  return value.replace(/[^\w$.-]/g, '').slice(0, 60) || fallback;
}

/**
 * First frame in our own code as `file:function`, with the line only when asked. Only lines after
 * the header count: the header repeats the message, which may hold frame-like lines with an
 * address, and each different one would be a new kind. An unknown header gives `none`.
 */
function ownFrame(stack: unknown, message: unknown, skip?: RegExp, withLine = false): string {
  if (typeof stack !== 'string') return 'none';
  const body = stackBody(stack, typeof message === 'string' ? message : '');
  if (body === undefined) return 'none';
  for (const line of body.split('\n')) {
    const match = FRAME.exec(line);
    if (!match) continue;
    const file = (match[2] ?? '').replace(/^file:\/\//, '');
    if (file.startsWith('node:') || file.includes('/node_modules/')) continue;
    const own = OWN_FILE.exec(file)?.[1];
    if (!own || skip?.test(file)) continue;
    const name = (match[1] ?? '').replace(/ \[as [^\]]*\]$/, '');
    const at = withLine ? `:${match[3]}` : '';
    return `${own.slice(-MAX_PART)}:${safeName(name, 'anonymous')}${at}`;
  }
  return 'none';
}

const asObject = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

/**
 * What the report cap counts an error as: class, fixed code and place, never the message. An
 * operator alert counts by the place that raised it, and its text, ids only, goes to the drop log.
 */
export function reportInput(error: unknown, alert: boolean): ReportGateInput {
  const original = asObject(error);
  if (alert) {
    const message = typeof original?.message === 'string' ? original.message : '';
    // An alert raised after a commit carries the stack of the place that raised it, taken from
    // an `Error` without a message.
    const raisedAt = typeof original?.raisedAt === 'string' ? original.raisedAt : undefined;
    const stack = raisedAt ?? original?.stack;
    // With the line: two alerts raised in one function may be two different money problems,
    // and as one kind the second would be cut as a repeat of the first. A deploy that moves
    // lines makes every alert look new once, which the alert budget (6 a window) still bounds.
    // Ordinary errors stay without it, so a deploy does not reset their per-kind spacing.
    return {
      kind: `alert ${ownFrame(stack, raisedAt === undefined ? message : '', ALERT_HELPERS, true)}`,
      alert: true,
      alertText: message.slice(0, 300),
    };
  }
  const { type, code } = describeError(error);
  const fixedCode = code ? `(${safeName(code, '')})` : '';
  // describeError reads `raw` for pino copies; the stack is taken from the same object.
  const source = asObject(original?.raw) ?? original;
  return {
    kind: `${safeName(type, 'Unknown')}${fixedCode} ${ownFrame(source?.stack, source?.message)}`,
  };
}
