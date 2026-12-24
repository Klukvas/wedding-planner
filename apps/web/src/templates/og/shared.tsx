/** Pieces of the link previews. The renderer knows flex boxes and images, not grids or cqi. */
import { fitPixels, lineCount, textEm, words } from '@/lib/fit';
import type { ThemeTokens } from '@wp/core/contracts/site';

export const OG_SIZE = { width: 1200, height: 630 };

export interface Art {
  tokens: ThemeTokens;
  partners: readonly [string, string];
  connector: string;
  /** YYYY-MM-DD */
  date: string;
  /** Display face, for measuring names. */
  face: string;
  /** Whether the face ships an italic; a faked one is not drawn. */
  italic: boolean;
}

export const dateParts = (date: string) => {
  const [year, month, day] = date.split('-');
  return { year: year!, month: month!, day: day! };
};

export const dotted = (date: string) => {
  const { day, month, year } = dateParts(date);
  return `${day} · ${month} · ${year}`;
};

export const initial = (name: string) => (Array.from(name.trim())[0] ?? '').toLocaleUpperCase();

export const drawing = (
  width: number,
  height: number,
  color: string,
  stroke: number,
  body: string,
) =>
  `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`,
  ).toString('base64')}`;

/** The largest size at which both names, wrapped as needed, fit the box. */
export function fitNames(
  names: readonly string[],
  face: string,
  {
    ideal,
    room,
    height,
    leading,
  }: { ideal: number; room: number; height: number; leading: number },
): number {
  let size = fitPixels(names, face, { ideal, room });
  const stack = () =>
    names.reduce((sum, name) => sum + lineCount(name, face, size, room), 0.6) * size * leading;
  while (size > 30 && stack() > height) size -= 2;
  return size;
}

export const fitsOneLine = (text: string, face: string, size: number, room: number) =>
  textEm(text, face) * size * 1.08 <= room;

/** Two names with the joining word between them, stacked. */
export function Stack({
  art,
  names = art.partners,
  size,
  room,
  leading = 1.02,
  align = 'center',
  color = art.tokens.ink,
  hyphenGap = 0,
}: {
  art: Art;
  names?: readonly string[];
  size: number;
  room: number;
  leading?: number;
  align?: 'center' | 'flex-start' | 'flex-end';
  color?: string;
  /** Room in em after a hyphen, for a script whose capitals reach back over it. */
  hyphenGap?: number;
}) {
  const textAlign = align === 'center' ? 'center' : align === 'flex-end' ? 'right' : 'left';
  const type = { fontSize: size, lineHeight: leading, color } as const;
  const pieces = (text: string) => (
    <div style={{ display: 'flex', flexWrap: 'wrap', maxWidth: room, ...type }}>
      {words(text).map((word, i) => {
        const hyphenated = word.endsWith('-');
        return (
          <div key={i} style={{ display: 'flex', marginRight: size * (hyphenated ? 0 : 0.26) }}>
            {hyphenated ? word.slice(0, -1) : word}
            {hyphenated ? (
              // The hyphen comes from another subset file; set apart, it cannot be overrun.
              <div style={{ display: 'flex', margin: `0 ${size * hyphenGap}px` }}>-</div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
  const line = (text: string) =>
    hyphenGap && text.includes('-') ? (
      pieces(text)
    ) : (
      <div style={{ display: 'flex', maxWidth: room, justifyContent: align, textAlign, ...type }}>
        {text}
      </div>
    );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: align }}>
      {line(names[0]!)}
      <div
        style={{
          display: 'flex',
          fontSize: Math.round(size * 0.44),
          lineHeight: 1.3,
          fontStyle: art.italic ? 'italic' : 'normal',
          color: art.tokens.accent,
        }}
      >
        {art.connector}
      </div>
      {line(names[1]!)}
    </div>
  );
}
