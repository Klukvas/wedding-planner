/** Cells of the guest list export. Pure; the server streams them as CSV or XLSX. */

/** A spreadsheet runs a cell that starts like a formula, so it is prefixed as text (D29). */
const FORMULA_START = /^[=+\-@\t\r]/;

export const exportCell = (value: string): string =>
  FORMULA_START.test(value) ? `'${value}` : value;

/** The importer reads our own files back, without the guard added above. */
export const unguardCell = (value: string): string => value.replace(/^'(?=[=+\-@])/, '');

export function csvLine(cells: readonly string[]): string {
  const quoted = cells.map((cell) => {
    const safe = exportCell(cell);
    return /[",;\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  });
  return `${quoted.join(',')}\r\n`;
}
