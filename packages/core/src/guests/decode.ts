/** Character set and delimiter detection for guest lists exported by spreadsheet programs. */
export type TextEncodingName = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1251' | 'windows-1250';

const isHigh = (byte: number) => byte >= 0x80;
const isAsciiLetter = (byte: number) =>
  (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);

/**
 * Both single-byte code pages accept any input. A Cyrillic word is a run of high bytes on its
 * own, while Polish diacritics sit inside words written with Latin letters.
 */
function singleByteEncoding(bytes: Uint8Array): TextEncodingName {
  let cyrillic = 0;
  let polish = 0;
  let start = 0;
  while (start < bytes.length) {
    let end = start;
    while (end < bytes.length && isHigh(bytes[end]!)) end += 1;
    if (end > start) {
      const inLatinWord = isAsciiLetter(bytes[start - 1] ?? 0) || isAsciiLetter(bytes[end] ?? 0);
      if (inLatinWord) polish += end - start;
      else cyrillic += end - start;
    }
    start = end + 1;
  }
  return cyrillic > polish ? 'windows-1251' : 'windows-1250';
}

export function detectEncoding(bytes: Uint8Array): TextEncodingName {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return 'utf-8';
  } catch {
    return singleByteEncoding(bytes);
  }
}

/** The decoder drops a byte order mark by itself. */
export function decodeText(bytes: Uint8Array): { text: string; encoding: TextEncodingName } {
  const encoding = detectEncoding(bytes);
  return { text: new TextDecoder(encoding).decode(bytes), encoding };
}

export type Delimiter = ',' | ';' | '\t';

/** The candidate that appears most often outside quotes in the header line. */
export function detectDelimiter(text: string): Delimiter {
  const counts: Record<Delimiter, number> = { ';': 0, ',': 0, '\t': 0 };
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else if (!quoted && char in counts) counts[char as Delimiter] += 1;
  }
  const [best] = (Object.entries(counts) as [Delimiter, number][]).sort((a, b) => b[1] - a[1]);
  return best && best[1] > 0 ? best[0] : ',';
}
