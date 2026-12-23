import * as Sentry from '@sentry/node';
import { maskUrl } from '@wp/core/mask';
import {
  DATABASE_ERROR_MESSAGE,
  isDatabaseError,
  isDatabaseErrorType,
} from '../common/safe-error.js';

export interface ErrorReporter {
  capture(error: unknown): void;
}

/** Last gate before an event leaves, so it also covers errors captured by Sentry itself. */
export function scrubEvent<T extends Sentry.ErrorEvent>(event: T, hint: Sentry.EventHint): T {
  if (event.request?.url) event.request.url = maskUrl(event.request.url);
  const database = isDatabaseError(hint.originalException);
  if (database) {
    delete event.extra;
    if (event.message) event.message = DATABASE_ERROR_MESSAGE;
  }
  for (const value of event.exception?.values ?? []) {
    if (database || isDatabaseErrorType(value.type ?? '')) value.value = DATABASE_ERROR_MESSAGE;
    else if (value.value) value.value = maskUrl(value.value);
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
    beforeBreadcrumb(breadcrumb) {
      if (typeof breadcrumb.data?.url === 'string') {
        breadcrumb.data.url = maskUrl(breadcrumb.data.url);
      }
      if (breadcrumb.message) breadcrumb.message = maskUrl(breadcrumb.message);
      return breadcrumb;
    },
  });
  return { capture: (error) => void Sentry.captureException(error) };
}
