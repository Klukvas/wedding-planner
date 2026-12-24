import * as Sentry from '@sentry/node';
import { maskUrl } from '@wp/core/mask';
import {
  DATABASE_ERROR_MESSAGE,
  describeError,
  isDatabaseError,
  isDatabaseErrorType,
} from '../common/safe-error.js';

export interface ErrorReporter {
  capture(error: unknown): void;
}

/** A message we wrote ourselves for the operator, with ids only; it is sent as it is. */
export class OperatorAlert extends Error {
  override name = 'OperatorAlert';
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
    event.request = { method, ...(url ? { url: maskUrl(url) } : {}) };
  }
  delete event.extra;
  delete event.breadcrumbs;
  delete event.user;
  delete event.logentry;
  if (error instanceof OperatorAlert) return event;
  delete event.message;
  const database = isDatabaseError(error);
  const { code } = describeError(error);
  for (const value of event.exception?.values ?? []) {
    value.value = database || isDatabaseErrorType(value.type ?? '') ? DATABASE_ERROR_MESSAGE : code;
  }
  return event;
}

/** A no-op until a DSN is configured. No request data, cookies or bodies are ever attached. */
export function createErrorReporter(dsn: string | undefined, environment: string): ErrorReporter {
  if (!dsn) return { capture: () => undefined };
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
    beforeSend: scrubEvent,
    // Breadcrumbs repeat log lines and addresses; the frames say where it failed.
    beforeBreadcrumb: () => null,
  });
  return { capture: (error) => void Sentry.captureException(error) };
}
