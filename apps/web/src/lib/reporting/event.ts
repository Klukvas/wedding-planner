/**
 * What an error report may carry. It is built from nothing but the error and a path, so there is
 * no request, user or breadcrumb that could slip through.
 */
import { maskUrl } from '@wp/core/mask';

export interface Report {
  name: string;
  message: string;
  stack?: string;
  /** A route pattern or a path; secrets and queries are removed either way. */
  path?: string;
}

const MAX_TEXT = 500;
const MAX_FRAMES = 30;

/** Queries and fragments go whole: nothing in them helps to find a fault. */
const withoutQueries = (text: string) => text.replace(/(\/[\w\-./[\]%]*)[?#][^\s"')]*/g, '$1');

export function scrubText(text: string): string {
  return withoutQueries(maskUrl(text))
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g, '[email]')
    .replace(/\+?\d[\d\s()-]{7,}\d/g, '[number]')
    .replace(/"[^"]*"/g, '"[text]"')
    .slice(0, MAX_TEXT);
}

export const scrubPath = (path: string) => maskUrl(path.split(/[?#]/)[0] ?? '').slice(0, MAX_TEXT);

interface Frame {
  function: string;
  filename: string;
  lineno: number;
  colno: number;
}

/** Function, file and position only; Sentry wants the innermost call last. */
export function framesOf(stack: string): Frame[] {
  const frames: Frame[] = [];
  for (const line of stack.split('\n')) {
    const match = /^\s*(?:at\s+(?:(.*?)\s+\()?|(.*?)@)(.+?):(\d+):(\d+)\)?\s*$/.exec(line);
    if (!match) continue;
    frames.push({
      function: (match[1] ?? match[2] ?? '?').slice(0, 100),
      filename: scrubPath(match[3]!),
      lineno: Number(match[4]),
      colno: Number(match[5]),
    });
    if (frames.length === MAX_FRAMES) break;
  }
  return frames.reverse();
}

export function sentryEvent(
  report: Report,
  meta: { id: string; time: string; environment: string; source: 'browser' | 'web-server' },
) {
  const frames = framesOf(report.stack ?? '');
  return {
    event_id: meta.id,
    timestamp: meta.time,
    platform: meta.source === 'browser' ? 'javascript' : 'node',
    environment: meta.environment,
    tags: { source: meta.source },
    transaction: report.path ? scrubPath(report.path) : undefined,
    exception: {
      values: [
        {
          type: scrubText(report.name) || 'Error',
          value: scrubText(report.message),
          ...(frames.length ? { stacktrace: { frames } } : {}),
        },
      ],
    },
  };
}

/** `https://key@host/42` → where envelopes go and the key that signs them. */
export function parseDsn(dsn: string): { url: string; key: string } | null {
  try {
    const { protocol, username, host, pathname } = new URL(dsn);
    const parts = pathname.split('/').filter(Boolean);
    const project = parts.pop();
    if (!username || !project) return null;
    const prefix = parts.length ? `/${parts.join('/')}` : '';
    return { url: `${protocol}//${host}${prefix}/api/${project}/envelope/`, key: username };
  } catch {
    return null;
  }
}

export const errorReport = (error: unknown, path?: string): Report => ({
  name: error instanceof Error ? error.name : 'Error',
  message: error instanceof Error ? error.message : String(error),
  stack: error instanceof Error ? error.stack : undefined,
  path,
});
