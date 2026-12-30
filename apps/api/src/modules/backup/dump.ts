import type { Row } from './selection.js';

const fields = [
  'storageKey',
  'purpose',
  'weddingId',
  'studioId',
  'deletedAt',
  'expiresAt',
] as const;

// COPY escapes are bytes, including octal escapes for parts of a UTF-8 sequence.
function unescapeField(value: string): string | null {
  if (value === '\\N') return null;
  if (!value.includes('\\')) return value;
  const escapes: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
  const binary = Buffer.from(value)
    .toString('latin1')
    .replace(/\\([0-7]{1,3}|x[\da-fA-F]{1,2}|.|$)/g, (_, token: string) => {
      if (!token) throw new Error();
      if (/^[0-7]/.test(token)) return String.fromCharCode(parseInt(token, 8));
      if (token.startsWith('x') && token.length > 1)
        return String.fromCharCode(parseInt(token.slice(1), 16));
      return escapes[token] ?? token;
    });
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(binary, 'latin1'));
}

/** pg_restore --data-only --table=StoredFile. A truncated or empty pipe is not an empty table. */
export function dumpRows(sql: string): Row[] {
  let columns: string[] | undefined;
  let ended = false;
  const rows: Row[] = [];
  for (const line of sql.split(/\r?\n/)) {
    if (!columns || ended) {
      if (!line.startsWith('COPY ')) continue;
      const header = /^COPY (?:(?:public|"public")\.)?"StoredFile" \(([^)]+)\) FROM stdin;$/.exec(
        line,
      );
      if (!header || ended) throw new Error();
      columns = header[1]!.split(',').map((name) => name.trim().replace(/^"([^"]+)"$/, '$1'));
      if (new Set(columns).size !== columns.length || fields.some((f) => !columns!.includes(f)))
        throw new Error();
    } else if (line === '\\.') {
      ended = true;
    } else {
      const values = line.split('\t');
      if (values.length !== columns.length) throw new Error();
      const get = (field: (typeof fields)[number]) =>
        unescapeField(values[columns!.indexOf(field)]!);
      const storageKey = get('storageKey');
      const purpose = get('purpose');
      if (!storageKey || !purpose) throw new Error();
      rows.push({
        storageKey,
        purpose,
        weddingId: get('weddingId'),
        studioId: get('studioId'),
        deletedAt: get('deletedAt'),
        expiresAt: get('expiresAt'),
      });
    }
  }
  if (!ended) throw new Error();
  return rows;
}
