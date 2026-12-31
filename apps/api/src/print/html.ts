/**
 * The page shell shared by every printed document. All sizes are millimetres or points; guest
 * data only ever enters through `esc`.
 */
import { CABINET_FONTS } from '@wp/config/fonts';
import type { Locale } from '@wp/config/locales';
import type { PrintTheme } from '@wp/core/print';
import { fontFaces, fontStack } from './fonts.js';
import type { PrintStrings } from './strings.js';

export interface DocumentContext {
  locale: Locale;
  strings: PrintStrings;
  theme: PrintTheme;
  couple: [string, string];
  /** Text laid over every page on plans that carry a watermark. */
  watermark: string | null;
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export const esc = (value: string | number): string =>
  String(value).replace(/[&<>"']/g, (c) => ENTITIES[c]!);

export const coupleLine = ({ couple }: DocumentContext): string =>
  couple.filter(Boolean).join(' & ');

export function formatDate(date: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
    .format(new Date(`${date}T00:00:00Z`))
    .replace(/\s?р\.$/, '');
}

const PAGE_NUMBER = "font-family:'Golos Text';font-size:7.5pt;color:#4c595f";

/** The strip a sheet gives up so that the sheets of a package are numbered with its flowing pages. */
const NUMBER_STRIP_MM = 6;

const SHEETS = [
  ['a4', 210, 296.8],
  ['a4l', 297, 209.8],
  ['a3', 297, 419.8],
  ['a3l', 420, 296.8],
] as const;

const NUMBERED = SHEETS.map(
  ([name, width, height]) => `
@page p-${name}{size:${width}mm ${Math.ceil(height)}mm;margin:0 0 ${NUMBER_STRIP_MM}mm;
  @bottom-right{content:counter(page) ' / ' counter(pages);${PAGE_NUMBER};vertical-align:top;padding-right:8mm}}
.sheet-${name}{height:${(height - NUMBER_STRIP_MM).toFixed(1)}mm}`,
).join('');

/**
 * Sheets with absolute layout, and sheets whose content flows on to further pages. Chromium
 * shrinks the whole file, the plan drawn to scale included, when anything is wider than its
 * page, so flowing content breaks long words and may never stick out.
 */
const PAGES = `
@page p-a4{size:210mm 297mm;margin:0}
@page p-a4l{size:297mm 210mm;margin:0}
@page p-a3{size:297mm 420mm;margin:0}
@page p-a3l{size:420mm 297mm;margin:0}
@page flow{size:210mm 297mm;margin:14mm 14mm 16mm;
  @bottom-right{content:counter(page) ' / ' counter(pages);${PAGE_NUMBER}}}
.sheet{position:relative;overflow:hidden;break-inside:avoid}
.sheet-a4{page:p-a4;width:210mm;height:296.8mm}
.sheet-a4l{page:p-a4l;width:297mm;height:209.8mm}
.sheet-a3{page:p-a3;width:297mm;height:419.8mm}
.sheet-a3l{page:p-a3l;width:420mm;height:296.8mm}
.flow{page:flow;overflow-wrap:anywhere;overflow-x:clip}
.sheet+.sheet,.sheet+.flow,.flow+.sheet,.flow+.flow{break-before:page}
.abs{position:absolute}`;

/**
 * Points for the watermark. A long name keeps the width the mark had at 56pt with 15 letters; a
 * short one grows up to 84pt, where "Mirtelia" covers about as much page as that mark did.
 */
export function watermarkSize(text: string): number {
  return Math.max(24, Math.min(84, Math.round((56 * 15) / Math.max(1, [...text].length))));
}

function css({ theme, watermark }: DocumentContext): string {
  const display = fontStack(theme.display);
  const text = fontStack(theme.text);
  return `${PAGES}
:root{--ink:${theme.ink};--muted:${theme.muted};--accent:${theme.accent};--rule:${theme.rule}}
*{margin:0;padding:0;box-sizing:border-box}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font-family:'Golos Text',sans-serif;color:var(--ink);font-kerning:normal;
  font-variant-numeric:lining-nums;line-height:1.3;text-rendering:geometricPrecision}
.display{font-family:${display.family};font-weight:${display.weight};font-synthesis:none}
.serif{font-family:${text.family};font-weight:${text.textWeight};font-synthesis:none}
.caps{text-transform:uppercase;letter-spacing:.2em}
.muted{color:var(--muted)}
.accent{color:var(--accent)}
.num{font-variant-numeric:tabular-nums lining-nums}
.watermark{position:fixed;left:-10%;top:42%;width:120%;transform:rotate(-32deg);text-align:center;
  font-size:${watermarkSize(watermark ?? '')}pt;font-weight:600;letter-spacing:.08em;color:rgba(31,35,38,.13);z-index:10;white-space:nowrap}`;
}

export interface DocumentPart {
  css: string;
  html: string;
}

/** `numbered` counts every page of the document in one sequence. */
export function htmlDocument(
  context: DocumentContext,
  parts: readonly DocumentPart[],
  { numbered = false } = {},
): string {
  const { theme, watermark, locale } = context;
  const fonts = fontFaces([...CABINET_FONTS, theme.display, theme.text]);
  const styles = [...new Set(parts.map((p) => p.css))].join('\n');
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<style>${fonts}
${css(context)}
${styles}${numbered ? NUMBERED : ''}</style></head>
<body${numbered ? ' class="numbered"' : ''}>${parts.map((p) => p.html).join('\n')}${
    watermark ? `<div class="watermark">${esc(watermark)}</div>` : ''
  }</body></html>`;
}

/**
 * Cut marks of a grid of cards, drawn only in the page margin. `x` and `y` are the cut
 * positions; `folds` are positions of folds, marked with a dashed tick on both sides.
 */
export function cropMarks(x: number[], y: number[], folds: number[] = []): string {
  const [left, right] = [Math.min(...x), Math.max(...x)];
  const [top, bottom] = [Math.min(...y), Math.max(...y)];
  const length = 6;
  const gap = 1.5;
  const line = (x1: number, y1: number, x2: number, y2: number, dash = '') =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"${dash}/>`;
  const marks = [
    ...x.flatMap((at) => [
      line(at, top - gap - length, at, top - gap),
      line(at, bottom + gap, at, bottom + gap + length),
    ]),
    ...y.flatMap((at) => [
      line(left - gap - length, at, left - gap, at),
      line(right + gap, at, right + gap + length, at),
    ]),
    ...folds.flatMap((at) => [
      line(left - gap - length, at, left - gap, at, ' stroke-dasharray="1 1"'),
      line(right + gap, at, right + gap + length, at, ' stroke-dasharray="1 1"'),
    ]),
  ];
  return `<svg class="abs" style="left:0;top:0" width="210mm" height="296mm" viewBox="0 0 210 296" stroke="#647a86" stroke-width="0.2">${marks.join('')}</svg>`;
}

/** A small olive sprig, the ornament of the cards. */
export const sprig = (width: number): string =>
  `<svg width="${width}mm" height="${width / 6}mm" viewBox="0 0 96 16" fill="none" stroke="var(--accent)" stroke-width="0.9" stroke-linecap="round">
<path d="M4 8H36M60 8H92"/><path d="M48 3.5c2.6 1.6 3.6 3 3.6 4.5S50.600 11 48 12.500C45.400 11 44.400 9.500 44.400 8S45.400 5.100 48 3.500Z"/>
<circle cx="40.500" cy="8" r="0.9"/><circle cx="55.500" cy="8" r="0.9"/></svg>`;
