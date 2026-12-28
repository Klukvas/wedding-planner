import { contactPhone, PHONE_SEPARATOR } from './timeline/contacts.js';

/**
 * Removes secrets carried in URLs before they reach logs, error reports or job payload dumps.
 * Applies to absolute and relative URLs.
 */
const PATH_PATTERNS: RegExp[] = [
  /(\/(?:i|t|find)\/)[^/?#\s"']+/gi,
  /(\/(?:unsubscribe|consent|verify|reset|join)\/)[^/?#\s"']+/gi,
  /(\/(?:public\/)?(?:invite-links|timeline-shares|finder|unsubscribe|consent)\/)[^/?#\s"']+/gi,
];
const QUERY_PATTERN = /([?&#](?:token|code|key|signature|search|q)=)[^&#\r\n]+/gi;

// Recognize complete diagnostic tokens before collecting digits. The alternatives are
// bounded or consume disjoint characters, so a failed match never retries a long suffix.
const TOKEN = new RegExp(
  [
    /\b[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\b/,
    /\bc[a-z\d]{24}\b/,
    /\b(?:0x[a-f\d]{1,64}|(?=\d{0,127}[a-f])[a-f\d]{24,128})\b/,
    /\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d)?\b/,
    /(?<=\d\d):\d\d:\d\d\.\d{1,9}Z?\b/,
    /\b(?:duration|elapsed|latency)[=:] ?\d{1,15}(?:\.\d{1,9})? ?(?:ns|us|ms|s|min)\b/,
    /\bv\d{1,4}(?:\.\d{1,6}){1,3}\b/,
    /(?<=\/)v\d{1,2}(?=\/)/,
    /\bHTTP\/\d\.\d\b(?: [1-5]\d\d \d{1,8}\.\d{1,9} (?:ns|us|ms|s|min)\b)?/,
    /\bChrome\/\d{1,3}\.0\.\d{4,6}\.\d{1,4}\b/,
    /(\d+|%3\d)/,
    /([\t[\]+/]|%2[bf]|%5[bd]|%09)/,
    /(%[cd][a-f\d]%[89ab][a-f\d]|%e[a-f\d](?:%[89ab][a-f\d]){2}|%f[0-4](?:%[89ab][a-f\d]){3}|%[0-7][a-f\d])/,
    new RegExp(`(${PHONE_SEPARATOR.source})`, 'u'),
    /%[a-f\d]{2}|./,
  ]
    .map((pattern) => pattern.source)
    .join('|'),
  'gisu',
);

function encodedSeparator(token: string): boolean {
  try {
    return PHONE_SEPARATOR.test(decodeURIComponent(token));
  } catch {
    // Malformed UTF-8 is a boundary, never part of a number.
    return false;
  }
}

function maskNumber(raw: string, count?: number) {
  // Only digits and known, complete separator escapes reach this point.
  const number = decodeURIComponent(raw);
  const digits = count ?? number.replace(/\D/g, '').length;
  if (digits >= 7 && number.includes('+')) return '[redacted]';
  if (digits >= 9 && (digits <= 15 || /\D/.test(number))) return '[redacted]';
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(number)) return '[redacted]';
  // The validator also accepts short national numbers and long 00-prefixed numbers.
  if (digits < 6 || digits > 32 || number.startsWith('+')) return raw;
  return contactPhone(number.replace(/\D/g, ''), 'Europe/Kyiv') ? '[redacted]' : raw;
}

function maskRun(value: string, start: number, end: number, digits: number) {
  const raw = value.slice(start, end);
  if (digits <= 15) return maskNumber(raw, digits);

  // Adjacent international URL segments may each be a phone. Keep other ambiguous
  // groups together so that whitespace between two phones cannot expose both.
  return raw
    .split(/((?:\/|%2f)(?=\+|%2b))/i)
    .map((part, i) => (i % 2 ? part : maskNumber(part)))
    .join('');
}

function maskPhones(value: string) {
  let out = '';
  let copied = 0;
  let start = 0;
  let end = 0;
  let digits = 0;
  let plus: number | undefined;

  function finish() {
    if (digits >= 4) {
      // Only include an opening area-code bracket if it closes inside the number.
      const prefix = value.slice(Math.max(0, start - 3), start);
      const area = /(?:\(|\[|%28|%5b)$/i.exec(prefix)?.[0];
      if (plus !== undefined) start = plus;
      else if (area && /[)\]]|%29|%5d/i.test(value.slice(start, end))) start -= area.length;
      out += value.slice(copied, start) + maskRun(value, start, end, digits);
      copied = end;
    }
    digits = 0;
    plus = undefined;
  }

  for (const token of value.matchAll(TOKEN)) {
    const [raw, number, extraSeparator, encoded, separator] = token;
    if (number) {
      if (!digits) start = token.index;
      digits += number.startsWith('%') ? 1 : number.length;
      end = token.index + raw.length;
    } else if (!digits && /^(?:\+|%2b)$/i.test(raw)) {
      plus = token.index;
    } else if (!separator && !extraSeparator && !(encoded && encodedSeparator(encoded))) {
      finish();
    }
  }
  finish();
  return out + value.slice(copied);
}

export function maskUrl(value: string): string {
  let out = value;
  for (const pattern of PATH_PATTERNS) out = out.replace(pattern, '$1[redacted]');
  return maskPhones(out.replace(QUERY_PATTERN, '$1[redacted]'));
}
