/**
 * Paper geometry of the printed documents, in millimetres. The hall plan is drawn at a true
 * scale: the largest of 1:50, 1:100 and 1:200 that fits the sheet, or tiles at 1:200.
 */

export type PaperSize = 'a4' | 'a3';
export type PlanScale = 50 | 100 | 200;

export const PAPER_MM: Record<PaperSize, { width: number; height: number }> = {
  a4: { width: 210, height: 297 },
  a3: { width: 297, height: 420 },
};

export const PLAN_SCALES: readonly PlanScale[] = [50, 100, 200];

/** Unprintable margin of home printers, and the room of the title and the scale bar. */
export const PLAN_MARGIN_MM = 10;
export const PLAN_HEADER_MM = 20;
export const PLAN_FOOTER_MM = 16;
/** Neighbouring tiles repeat this much, so they can be glued. */
export const TILE_OVERLAP_MM = 10;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlanTile {
  column: number;
  row: number;
  /** Part of the hall on this sheet, in centimetres. */
  view: Box;
}

export interface PlanLayout {
  scale: PlanScale;
  orientation: 'portrait' | 'landscape';
  page: { width: number; height: number };
  area: { width: number; height: number };
  columns: number;
  rows: number;
  tiles: PlanTile[];
}

export const paperMm = (cm: number, scale: PlanScale): number => (cm * 10) / scale;

function sheet(paper: PaperSize, orientation: PlanLayout['orientation']) {
  const { width, height } = PAPER_MM[paper];
  const page = orientation === 'portrait' ? { width, height } : { width: height, height: width };
  const area = {
    width: page.width - 2 * PLAN_MARGIN_MM,
    height: page.height - 2 * PLAN_MARGIN_MM - PLAN_HEADER_MM - PLAN_FOOTER_MM,
  };
  return { orientation, page, area };
}

/** `box` is what has to be on paper, in centimetres. */
export function planLayout(box: Box, paper: PaperSize): PlanLayout {
  const preferred = box.width >= box.height ? 'landscape' : 'portrait';
  const other = preferred === 'landscape' ? 'portrait' : 'landscape';
  const sheets = [sheet(paper, preferred), sheet(paper, other)];
  for (const scale of PLAN_SCALES) {
    const fit = sheets.find(
      ({ area }) =>
        paperMm(box.width, scale) <= area.width && paperMm(box.height, scale) <= area.height,
    );
    if (fit) {
      return { scale, ...fit, columns: 1, rows: 1, tiles: [{ column: 1, row: 1, view: box }] };
    }
  }

  const scale = 200;
  const cm = (mm: number) => (mm * scale) / 10;
  const count = (length: number, tile: number) =>
    length <= tile ? 1 : Math.ceil((length - cm(TILE_OVERLAP_MM)) / (tile - cm(TILE_OVERLAP_MM)));
  const tiled = sheets
    .map((s) => ({
      ...s,
      columns: count(box.width, cm(s.area.width)),
      rows: count(box.height, cm(s.area.height)),
    }))
    .sort((a, b) => a.columns * a.rows - b.columns * b.rows)[0]!;

  const stepX = cm(tiled.area.width - TILE_OVERLAP_MM);
  const stepY = cm(tiled.area.height - TILE_OVERLAP_MM);
  const tiles: PlanTile[] = [];
  for (let row = 0; row < tiled.rows; row += 1) {
    for (let column = 0; column < tiled.columns; column += 1) {
      tiles.push({
        column: column + 1,
        row: row + 1,
        view: {
          x: box.x + column * stepX,
          y: box.y + row * stepY,
          width: cm(tiled.area.width),
          height: cm(tiled.area.height),
        },
      });
    }
  }
  return { scale, ...tiled, tiles };
}

/** A round length for the scale bar that stays between about 30 and 100 mm on paper. */
export const scaleBarCm = (scale: PlanScale): number =>
  scale === 50 ? 200 : scale === 100 ? 500 : 1000;
