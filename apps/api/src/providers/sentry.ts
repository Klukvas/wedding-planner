import * as Sentry from '@sentry/node';
import { LIMITS } from '@wp/config/limits';
import { maskUrl } from '@wp/core/mask';
import type { ReportGateLimits } from '@wp/core/report-gate';
import { createReportGate, type ReportBudget } from '@wp/core/report-store';
import {
  DATABASE_ERROR_MESSAGE,
  describeError,
  isDatabaseError,
  isDatabaseErrorType,
  stackBody,
} from '../common/safe-error.js';
import { reportInput } from './report-kind.js';

export interface ErrorReporter {
  capture(error: unknown): void;
}

/** A message we wrote ourselves for the operator, with ids only; it is sent as it is. */
export class OperatorAlert extends Error {
  override name = 'OperatorAlert';

  /** `raisedAt`: stack of the place that raised it, when it is reported later (after a commit). */
  constructor(
    message: string,
    readonly raisedAt?: string,
  ) {
    super(message);
  }
}

/** Which budget of the report cap a process uses and where the cap keeps its counts. */
export interface ReportCap {
  budget: ReportBudget;
  directory: string;
  /** Used when `directory` cannot be written, before the cap falls back to memory. */
  fallbackDirectory?: string;
  logger: { warn(line: string): void; error?(line: string): void };
  /** Tests that check every route raise them; everything else uses the shared numbers. */
  limits?: ReportGateLimits;
}

// Public routes are reached with link tokens, slugs, subdomains and public ids. A slug or a
// subdomain can be a plain word or a name, so no mask can tell them from route words: all that
// follows the area goes. The controllers below keep their name; any other word after /public may
// be a token itself, so a public route added later loses it too. Express matches paths ignoring
// case and repeated slashes, so the pattern does too.
const PUBLIC_AREA = /^(\/+(?:api\/+v\d+\/+)?(public|guest))(?:\/+([^/]*))?(\/.*)?$/i;
const PUBLIC_CONTROLLERS = new Set([
  'brand',
  'brand-logos',
  'finder',
  'guest-sessions',
  'timeline-shares',
  'unsubscribe',
  'weddings',
]);
// A transaction name keeps its method, an absolute URL its origin, and odd input may carry both.
const PREFIX = /^(?:[a-z]+ +)?(?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?/i;

function cutPublic(path: string): string {
  const match = PUBLIC_AREA.exec(path);
  if (!match) return path;
  const [, area = '', kind = '', first, rest] = match;
  if (first === undefined) return path;
  const named = kind.toLowerCase() === 'public' && PUBLIC_CONTROLLERS.has(first.toLowerCase());
  if (!named) return `${area}/[redacted]`;
  return `${area}/${first}${rest ? '/[redacted]' : ''}`;
}

/** A URL or a transaction name without query, fragment, link tokens or public ids. */
export function scrubPath(value: string): string {
  const prefix = PREFIX.exec(value)?.[0] ?? '';
  // An encoded slash would hide the area and the segment after it, so it counts as a slash.
  const path = value
    .slice(prefix.length)
    .replace(/[?#][^]*$/, '')
    .replace(/%2f/gi, '/');
  return maskUrl(prefix + cutPublic(path));
}

/**
 * Last gate before an event leaves, so it also covers errors captured by Sentry itself. Other
 * errors are sent as their type, a fixed code and stack frames: a message can quote a name or
 * a diet note, and no scrubbing can tell those from words.
 */
export function scrubEvent<T extends Sentry.ErrorEvent>(event: T, hint: Sentry.EventHint): T {
  const error = hint.originalException;
  if (event.request) {
    const { url, method } = event.request;
    event.request = { method, ...(url ? { url: scrubPath(url) } : {}) };
  }
  // The SDK names the transaction after the raw request path.
  if (event.transaction) event.transaction = scrubPath(event.transaction);
  delete event.extra;
  delete event.breadcrumbs;
  delete event.user;
  delete event.logentry;
  if (error instanceof OperatorAlert) return event;
  delete event.message;
  const database = isDatabaseError(error);
  const { code } = describeError(error);
  const values = event.exception?.values ?? [];
  for (const [index, value] of values.entries()) {
    value.value = database || isDatabaseErrorType(value.type ?? '') ? DATABASE_ERROR_MESSAGE : code;
    const frames = value.stacktrace?.frames;
    if (!frames) continue;
    // The original error comes last, after its causes.
    if (index === values.length - 1)
      frames.splice(Math.max(0, frames.length - headerFrames(error)));
    value.stacktrace!.frames = frames.filter(
      (frame) => !frame.filename || CODE_FILE.test(frame.filename),
    );
  }
  return event;
}

// The SDK parses the header of a stack too, and any message line with " at " in it becomes a
// frame named after the rest of the line: a database address, a host with a port, plain words.
// Code is an absolute path or a Node module; V8 writes the other two for native calls.
const CODE_FILE = /^(?:\/|node:|<anonymous>$|index \d+$)/;

/**
 * How many frames the SDK took from the header (`Name: message`) of the error's own stack. The
 * header comes first, so they are the innermost, last frames; this also drops a message line
 * that imitates a real frame, which no rule on the frame can tell apart.
 */
function headerFrames(error: unknown): number {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return 0;
  const body = stackBody(error.stack, error.message);
  if (body === undefined) return 0;
  return Sentry.defaultStackParser(error.stack.slice(0, error.stack.length - body.length)).length;
}

/** A no-op until a DSN is configured. No request data, cookies or bodies are ever attached. */
export function createErrorReporter(
  dsn: string | undefined,
  environment: string,
  cap: ReportCap,
): ErrorReporter {
  if (!dsn) return { capture: () => undefined };
  const gate = createReportGate({
    directory: cap.directory,
    fallbackDirectory: cap.fallbackDirectory,
    budget: cap.budget,
    limits: cap.limits ?? LIMITS.serverReports,
    log: (line) => cap.logger.warn(line),
    logError: (line) => (cap.logger.error ? cap.logger.error(line) : cap.logger.warn(line)),
  });
  Sentry.init({
    dsn,
    environment,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
    },
    // After scrubbing, and here rather than in capture, so what the SDK catches by itself
    // (uncaught exceptions, unhandled rejections) counts against the same bound.
    beforeSend: (event, hint) => {
      const scrubbed = scrubEvent(event, hint);
      const error = hint.originalException;
      return gate.shouldSend(reportInput(error, error instanceof OperatorAlert)) ? scrubbed : null;
    },
    // Otherwise every outgoing request, to any provider, carries trace ids and our public key.
    tracePropagationTargets: [],
    // Breadcrumbs repeat log lines and addresses; the frames say where it failed.
    beforeBreadcrumb: () => null,
  });
  return { capture: (error) => void Sentry.captureException(error) };
}
