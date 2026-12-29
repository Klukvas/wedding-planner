/**
 * What an error report may carry: the type of the error, a fixed code, stack frames and a path.
 * Messages are never read, because they can quote names and diet notes, and no scrubbing can
 * tell a name from a word.
 */
import { maskUrl } from '@wp/core/mask';

export interface Report {
  name: string;
  /** A code a program gave the error, never a sentence. */
  code?: string;
  stack?: string;
  /** A route pattern or a path; secrets and queries are removed either way. */
  path?: string;
}

const MAX_PATH = 500;
const MAX_FRAMES = 30;

const TYPE = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;
const CODE = /^[A-Za-z0-9_]{1,40}$/;
const FUNCTION = /^[\w$.<>[\] ]{1,100}$/;
const SOURCE = /^(?:https?:|file:|node:|webpack|\/|[\w.-]+\/)\S*$/;

// Pages reached with a link token, a public id or a slug. A slug can be a plain word or a name,
// so no mask tells it from a route word: all that follows the area goes. The web server reports
// route patterns instead, and those are worth keeping.
const LINK_AREAS = new Set([
  'i',
  'g',
  't',
  'find',
  'unsubscribe',
  'consent',
  'verify',
  'reset',
  'join',
]);
// `[publicId]`, `[...slug]`, and what this function itself writes, so a second pass keeps it.
const PATTERN = /^\[{1,2}(?:\.{3})?[A-Za-z_]{1,40}\]{1,2}$/;
// Ids carry a digit or are long; route words are short and plain.
const looksLikeId = (segment: string) => /\d/.test(segment) || segment.length > 20;
// An absolute URL keeps its origin.
const ORIGIN = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i;

/** Route words and patterns stay; link areas lose what follows them, ids elsewhere become [id]. */
function cutRoute(path: string): string {
  const segments = path.split(/\/+/);
  const out: string[] = [];
  for (const [index, segment] of segments.entries()) {
    out.push(PATTERN.test(segment) || !looksLikeId(segment) ? segment : '[id]');
    if (!LINK_AREAS.has(segment.toLowerCase())) continue;
    const next = segments[index + 1];
    if (next !== undefined && next !== '' && !PATTERN.test(next)) {
      out.push('[redacted]');
      break;
    }
  }
  return out.join('/');
}

/** Query, fragment, link tokens and ids out; Express and Next ignore repeated slashes, so do we. */
export function scrubPath(value: string): string {
  const bare = value.split(/[?#]/)[0] ?? '';
  const origin = ORIGIN.exec(bare)?.[0] ?? '';
  return maskUrl(origin + cutRoute(bare.slice(origin.length))).slice(0, MAX_PATH);
}

const CODE_FILE = /\.(?:[mc]?js|jsx|[mc]?ts|tsx)$/i;

/**
 * Code files are named by the build and by packages, not by anyone's data, and their digits and
 * hashes are what lets a frame be traced, so the id rule would ruin them. Anything else is the
 * page itself (inline scripts carry the document address) and is scrubbed as a path. A file
 * under a link area may still be the link, so that one is cut as well.
 */
function frameFile(source: string): string {
  const bare = source.split(/[?#]/)[0] ?? '';
  const origin = ORIGIN.exec(bare)?.[0] ?? '';
  const first = bare.slice(origin.length).split('/').find(Boolean) ?? '';
  if (!CODE_FILE.test(bare) || LINK_AREAS.has(first.toLowerCase())) return scrubPath(source);
  return maskUrl(bare).slice(0, MAX_PATH);
}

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
    if (!match || !SOURCE.test(match[3]!)) continue;
    const name = match[1] ?? match[2] ?? '';
    frames.push({
      function: FUNCTION.test(name) ? name : '?',
      filename: frameFile(match[3]!),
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
          type: TYPE.test(report.name) ? report.name : 'Error',
          value: report.code && CODE.test(report.code) ? report.code : undefined,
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

/**
 * What the report cap counts a web-server error as: class and route pattern. Never the message,
 * the address or the code, because `errorReport` falls back to the digest, which Next makes from
 * the message.
 */
export function serverReportKind(error: unknown, routePath: string | undefined): string {
  const name = error instanceof Error && TYPE.test(error.name) ? error.name : 'Error';
  return `${name} ${routePath ? scrubPath(routePath) : 'none'}`;
}

export function errorReport(error: unknown, path?: string): Report {
  if (!(error instanceof Error)) return { name: 'Error', path };
  const { code, digest } = error as { code?: unknown; digest?: unknown };
  const fixed = [code, digest].find((v): v is string => typeof v === 'string' && CODE.test(v));
  // The head of a stack repeats the message: only what follows it goes further.
  const stack = error.stack ?? '';
  const at = error.message ? stack.indexOf(error.message) : -1;
  return {
    name: error.name,
    code: fixed,
    stack: framesText(at < 0 ? stack : stack.slice(at + error.message.length)),
    path,
  };
}

/** Frame lines only, so nothing else of a stack ever leaves the browser. */
const framesText = (stack: string) =>
  stack
    .split('\n')
    .filter((line) => /:\d+:\d+\)?\s*$/.test(line) && /^\s*at\s|@/.test(line))
    .slice(0, MAX_FRAMES)
    .join('\n');
