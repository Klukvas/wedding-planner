import * as Sentry from '@sentry/node';
import { maskUrl } from '@wp/core/mask';

export interface ErrorReporter {
  capture(error: unknown): void;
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
    beforeSend(event) {
      if (event.request?.url) event.request.url = maskUrl(event.request.url);
      for (const value of event.exception?.values ?? []) {
        if (value.value) value.value = maskUrl(value.value);
      }
      return event;
    },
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
