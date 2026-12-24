/** A table's number stays on its table: it shrinks, breaks, or is cut before it meets a chair. */
import { paramsOf, type PlacedElement } from '../floor/index.js';
import { printTextWidth } from './plan-labels.js';

export interface TableLabelFit {
  lines: string[];
  fontSize: number;
}

export interface LabelRoom {
  width: number;
  height: number;
}

/** The upright box free for a label inside a table top. */
export function tableLabelRoom(element: PlacedElement): LabelRoom {
  const { type, w, h, rotation } = element;
  const params = paramsOf(element);
  let width = type === 'banquet' ? w / params.modules! : w;
  let height = type === 't' || type === 'u' ? params.depth! : h;
  const turn = ((rotation % 180) + 180) % 180;
  if (turn === 90) [width, height] = [height, width];
  // Text stays upright, so at any other angle only the narrow way is certain.
  else if (turn !== 0) width = height = Math.min(width, height);
  return type === 'round'
    ? { width: width * 0.82, height: height * 0.62 }
    : { width: width * 0.9, height: height * 0.8 };
}

const splits = (text: string): [string, string][] =>
  [...text.matchAll(/[\s-]+/g)].map((gap) => [
    text.slice(0, gap.index + (gap[0].startsWith('-') ? 1 : 0)),
    text.slice(gap.index + gap[0].length),
  ]);

export function fitTableLabel(
  text: string,
  room: LabelRoom,
  { max, min }: { max: number; min: number },
): TableLabelFit {
  const sizeOf = (lines: string[]) =>
    Math.min(
      max,
      room.height / lines.length,
      ...lines.map((line) => room.width / printTextWidth(line, 1)),
    );
  if (sizeOf([text]) >= min) return { lines: [text], fontSize: sizeOf([text]) };
  const [best] = splits(text).sort((a, b) => sizeOf(b) - sizeOf(a));
  if (best && sizeOf(best) >= min) return { lines: best, fontSize: sizeOf(best) };
  // The legend and the lists carry the whole label.
  const letters = [...text];
  while (letters.length > 1 && printTextWidth(`${letters.join('')}…`, min) > room.width) {
    letters.pop();
  }
  return { lines: [`${letters.join('').trim()}…`], fontSize: min };
}
