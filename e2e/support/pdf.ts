import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Text and page sizes through poppler (pdftotext, pdfinfo), which must be installed. */
export async function readPdf(file: string) {
  const [text, info] = await Promise.all([
    run('pdftotext', ['-enc', 'UTF-8', file, '-'], { maxBuffer: 32 * 1024 * 1024 }),
    run('pdfinfo', ['-f', '1', '-l', '500', file]),
  ]);
  // pdftotext ends every page with a form feed.
  const pages = text.stdout.split('\f').slice(0, -1);
  const sizes = [...info.stdout.matchAll(/^Page\s+\d+ size:\s+([\d.]+) x ([\d.]+)/gm)].map(
    ([, width, height]) => [Math.round(Number(width)), Math.round(Number(height))],
  );
  return { pages, sizes };
}

/**
 * For comparing printed text: a name may wrap anywhere, and pdftotext drops the hyphen of one
 * broken after it, so spaces and hyphens are ignored on both sides.
 */
export const squash = (text: string) => text.replace(/[\s-]+/g, '');
