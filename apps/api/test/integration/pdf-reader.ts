/**
 * Just enough of a PDF reader to check what Chromium wrote: page sizes, embedded fonts and the
 * geometry of stroked paths in points, without a PDF library.
 */
import { inflateSync } from 'node:zlib';

export const PT_PER_MM = 72 / 25.4;

export interface PdfFacts {
  pages: { widthMm: number; heightMm: number }[];
  fonts: { name: string; embedded: boolean }[];
}

export function pdfFacts(pdf: Buffer): PdfFacts {
  const text = pdf.toString('latin1');
  const pages = [...text.matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => ({
    widthMm: Number(m[1]) / PT_PER_MM,
    heightMm: Number(m[2]) / PT_PER_MM,
  }));
  const fonts = [...text.matchAll(/<<\s*\/Type \/FontDescriptor[\s\S]*?>>\s*endobj/g)].map((m) => ({
    name: /\/FontName \/(\S+)/.exec(m[0])?.[1] ?? '',
    embedded: /\/FontFile[23]? \d+ 0 R/.test(m[0]),
  }));
  return { pages, fonts };
}

function streams(pdf: Buffer): string[] {
  const text = pdf.toString('latin1');
  const found: string[] = [];
  for (const match of text.matchAll(/stream\r?\n/g)) {
    const start = match.index + match[0].length;
    const end = text.indexOf('endstream', start);
    try {
      found.push(inflateSync(pdf.subarray(start, end)).toString('latin1'));
    } catch {
      // Not a compressed stream; drawing operators always are.
    }
  }
  return found;
}

type Matrix = [number, number, number, number, number, number];

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];

export interface Box {
  widthMm: number;
  heightMm: number;
}

/** The extent on paper of every stroked path. */
export function strokedBoxes(pdf: Buffer): Box[] {
  const boxes: Box[] = [];
  for (const stream of streams(pdf)) {
    if (!/\sS\s/.test(stream)) continue;
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    const stack: Matrix[] = [];
    let points: [number, number][] = [];
    const numbers: number[] = [];
    const add = (x: number, y: number) =>
      points.push([x * ctm[0] + y * ctm[2] + ctm[4], x * ctm[1] + y * ctm[3] + ctm[5]]);
    // Text strings are hex in these files, so splitting on space is enough.
    for (const token of stream.split(/\s+/)) {
      if (token === '') continue;
      const value = Number(token);
      if (!Number.isNaN(value)) {
        numbers.push(value);
        continue;
      }
      const n = numbers.splice(0);
      if (token === 'q') stack.push(ctm);
      else if (token === 'Q') ctm = stack.pop() ?? ctm;
      else if (token === 'cm') ctm = multiply(n as Matrix, ctm);
      else if (token === 'm' || token === 'l') add(n[0]!, n[1]!);
      else if (token === 'c') add(n[4]!, n[5]!);
      else if (token === 're') {
        const [x, y, w, h] = n as [number, number, number, number];
        add(x, y);
        add(x + w, y + h);
      } else if (token === 'S' || token === 's') {
        if (points.length > 1) {
          const xs = points.map(([x]) => x);
          const ys = points.map(([, y]) => y);
          boxes.push({
            widthMm: (Math.max(...xs) - Math.min(...xs)) / PT_PER_MM,
            heightMm: (Math.max(...ys) - Math.min(...ys)) / PT_PER_MM,
          });
        }
        points = [];
      } else if (token === 'f' || token === 'f*' || token === 'n' || token === 'B') points = [];
    }
  }
  return boxes;
}
