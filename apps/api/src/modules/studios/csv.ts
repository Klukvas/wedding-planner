/** Spreadsheet export: quoted, and cells that a spreadsheet would run as formulas are escaped. */
const FORMULA = /^[=+\-@\t\r]/;

function cell(value: string | number): string {
  const text = typeof value === 'number' || !FORMULA.test(value) ? String(value) : `'${value}`;
  return `"${text.replaceAll('"', '""')}"`;
}

/** The byte order mark makes Excel read Cyrillic as UTF-8. */
export const csv = (rows: readonly (readonly (string | number)[])[]): string =>
  `\ufeff${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
