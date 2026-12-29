import { maskUrl } from '@wp/core/mask';

/**
 * What logs and error reports may keep of an error. Database errors quote row values (dietary
 * notes, contacts) in their message, detail and metadata, so nothing else is copied over.
 */
export interface SafeError {
  type: string;
  message: string;
  code?: string;
  constraint?: string;
  /** Stack frames only: the header of a stack repeats the message. */
  stack: string;
}

export const DATABASE_ERROR_MESSAGE = 'Database error';

const DATABASE_TYPES = /^(PrismaClient\w*|DriverAdapterError|DatabaseError)$/;
const FRAME = /^\s+at .*(:\d+:\d+\)?|\(<anonymous>\))$/;
const IDENTIFIER = /^[A-Za-z0-9_.,-]{1,128}$/;

// Domain labels cannot hold a dot, '%' or '@', so a run of '%40' never backtracks far.
const EMAIL =
  /[^\s"'<>()[\]@,;:]{1,64}(?:@|%40)(?:[\p{L}\p{N}-]{1,63}\.){1,10}(?:\p{L}{2,24}|xn--[a-z\d-]{1,59})/giu;

/**
 * Labels e-mail addresses [address], as stored job failures do, then masks URL tokens and phones.
 * Addresses go first: a phone mask inside a local part would leave the rest of the address
 * behind. The label holds no digits or URL path, so the later masks leave it intact.
 */
export const maskText = (value: string): string => maskUrl(value.replace(EMAIL, '[address]'));

type Loose = Record<string, unknown>;

const asObject = (value: unknown): Loose | undefined =>
  typeof value === 'object' && value !== null ? (value as Loose) : undefined;

const typeOf = (error: Loose): string =>
  (error as { constructor?: { name?: string } }).constructor?.name ?? 'Error';

export const isDatabaseErrorType = (type: string): boolean => DATABASE_TYPES.test(type);

/** True also when a wrapper merely has a database error among its causes. */
export function isDatabaseError(error: unknown): boolean {
  let current = asObject(error);
  for (let depth = 0; current && depth < 5; depth += 1) {
    const fromPostgres = typeof current.severity === 'string' && typeof current.code === 'string';
    if (fromPostgres || isDatabaseErrorType(typeOf(current))) return true;
    if (typeof current.name === 'string' && isDatabaseErrorType(current.name)) return true;
    current = asObject(current.cause);
  }
  return false;
}

const identifier = (value: unknown): string | undefined => {
  const text = Array.isArray(value) ? value.join(',') : value;
  return typeof text === 'string' && IDENTIFIER.test(text) ? text : undefined;
};

export function stackFrames(stack: string, message = ''): string {
  const start = message ? stack.indexOf(message) : -1;
  return (start < 0 ? stack : stack.slice(start + message.length))
    .split('\n')
    .filter((line) => FRAME.test(line))
    .join('\n');
}

export function describeError(value: unknown): SafeError {
  // pino-http hands over its own copy of the error and keeps the original in `raw`.
  const error = asObject(asObject(value)?.raw) ?? asObject(value);
  if (!error) return { type: typeof value, message: 'A non-error value was thrown', stack: '' };

  const meta = asObject(error.meta);
  const driver = asObject(asObject(meta?.driverAdapterError)?.cause);
  const driverConstraint = asObject(driver?.constraint);
  const message = typeof error.message === 'string' ? error.message : '';
  const code = identifier(error.code) ?? identifier(driver?.originalCode);
  const constraint =
    identifier(error.constraint) ??
    identifier(driverConstraint?.index) ??
    identifier(driverConstraint?.fields) ??
    identifier(meta?.target);

  return {
    type: typeOf(error),
    message: isDatabaseError(error) ? DATABASE_ERROR_MESSAGE : maskText(message),
    ...(code ? { code } : {}),
    ...(constraint ? { constraint } : {}),
    stack: typeof error.stack === 'string' ? stackFrames(error.stack, message) : '',
  };
}
