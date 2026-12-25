/**
 * Ready-made halls for an empty plan: enough tables for the guest list, evenly set out. Nothing
 * lands in a cut corner of a shaped hall: the layout moves below the top cuts, slots that would
 * stand behind a wall stay empty and the hall grows by rows until every table has a place.
 */
import {
  CHAIR_OFFSET_CM,
  CHAIR_SIZE_CM,
  defaultSeats,
  DEFAULT_PARAMS,
  HALL_LIMITS,
  hallShape,
  outOfHall,
  type HallPart,
  type HallSize,
} from '@wp/core/floor';
import type { ElementDraft } from './adapter';

export type LayoutKind = 'round' | 'banquet';

export interface QuickStart {
  elements: ElementDraft[];
  widthCm: number;
  heightCm: number;
  tables: number;
  seats: number;
}

const ROUND = 180;
const AISLE = 50;
const REACH = CHAIR_OFFSET_CM + CHAIR_SIZE_CM / 2;
const BANQUET = { w: 600, h: 100 };
const MARGIN = 80;
const STAGE = { w: 600, h: 160 };
/** Space above the first row: stage and a walkway. */
const FRONT = MARGIN + STAGE.h + 100;
const DANCE_WIDTH = 500;

const roundUp = (value: number) => Math.ceil(value / 100) * 100;

export const seatsPerBanquet = (): number =>
  defaultSeats({ type: 'banquet', ...BANQUET, shapeParams: DEFAULT_PARAMS.banquet });

export const tablesFor = (guests: number, perTable: number): number =>
  Math.max(1, Math.ceil(guests / perTable));

export function quickStart(input: {
  kind: LayoutKind;
  tables: number;
  /** Seats of a round table. */
  perTable: number;
  hall: { widthCm: number; heightCm: number; parts?: readonly HallPart[] };
  stageText?: string;
}): QuickStart {
  const { kind, tables, hall } = input;
  const size = kind === 'round' ? { w: ROUND, h: ROUND } : BANQUET;
  const perTable = kind === 'round' ? input.perTable : seatsPerBanquet();
  const pitchX = size.w + (kind === 'round' ? 2 * REACH : 0) + AISLE;
  const pitchY = size.h + 2 * REACH + AISLE;

  const fitColumns = (width: number) => Math.max(1, Math.floor((width - 2 * MARGIN) / pitchX));
  // Two wings around a dance floor when the hall is wide enough and they fit its depth.
  const wings = Math.max(1, Math.floor((hall.widthCm - 2 * MARGIN - DANCE_WIDTH) / pitchX / 2));
  const wingRows = Math.ceil(tables / (2 * wings));
  const useWings =
    tables >= 4 &&
    hall.widthCm >= 2 * MARGIN + DANCE_WIDTH + 2 * pitchX &&
    FRONT + wingRows * pitchY + MARGIN <= hall.heightCm;

  // A plain hall is sized to fit the layout, so only a shaped one needs checking.
  const allowed = (draft: ElementDraft, room: HallSize) => !hall.parts?.length || fits(draft, room);
  const columns = useWings ? 2 * wings : Math.min(fitColumns(hall.widthCm), tables);
  const rows = Math.ceil(tables / columns);
  const widthCm = Math.max(hall.widthCm, roundUp(2 * MARGIN + columns * pitchX));
  const stage = (top: number): ElementDraft => ({
    type: 'stage',
    x: widthCm / 2,
    y: top + MARGIN / 2 + STAGE.h / 2,
    w: STAGE.w,
    h: STAGE.h,
    text: input.stageText,
    zIndex: 0,
  });
  const top = topOf(
    stage(0),
    { widthCm, heightCm: Math.max(hall.heightCm, roundUp(FRONT + rows * pitchY + MARGIN)) },
    hall.parts,
  );
  const xOf = (column: number, inRow: number) => {
    if (useWings) {
      return column < wings
        ? MARGIN + pitchX * (column + 0.5)
        : widthCm - MARGIN - pitchX * (columns - column - 0.5);
    }
    // A short last row is centred.
    return widthCm / 2 + (column - (inRow - 1) / 2) * pitchX;
  };
  const table = (x: number, y: number, index: number): ElementDraft => ({
    type: kind,
    x: Math.round(x),
    y: Math.round(y),
    w: size.w,
    h: size.h,
    seatCount: perTable,
    tableLabel: String(index + 1),
    zIndex: index + 1,
  });
  const layout = (heightCm: number) => {
    const room: HallSize = { widthCm, heightCm, parts: hall.parts };
    const placed: ElementDraft[] = [];
    let row = 0;
    for (; top + FRONT + (row + 1) * pitchY + MARGIN <= heightCm; row += 1) {
      if (placed.length === tables) break;
      // Only a short last row of a plain hall is centred; a shaped one may still skip slots.
      const inRow = useWings ? columns : Math.min(columns, tables - placed.length);
      for (let column = 0; column < inRow && placed.length < tables; column += 1) {
        const y = top + FRONT + pitchY * (row + 0.5);
        const next = table(xOf(column, inRow), y, placed.length);
        if (allowed(next, room)) placed.push(next);
      }
    }
    return { placed, rows: row, room };
  };

  let heightCm = Math.max(hall.heightCm, roundUp(top + FRONT + rows * pitchY + MARGIN));
  let result = layout(heightCm);
  for (let step = 0; result.placed.length < tables && step < MAX_GROWTH; step += 1) {
    const taller = Math.min(HALL_LIMITS.maxCm, roundUp(heightCm + pitchY));
    if (taller === heightCm) break;
    heightCm = taller;
    result = layout(heightCm);
  }

  const elements: ElementDraft[] = [];
  if (allowed(stage(top), result.room)) elements.push(stage(top));
  if (useWings) {
    const inner = widthCm - 2 * (MARGIN + wings * pitchX);
    const height = Math.min(600, result.rows * pitchY - AISLE);
    const dance: ElementDraft = {
      type: 'dance_floor',
      x: widthCm / 2,
      y: top + FRONT + (result.rows * pitchY) / 2,
      w: Math.max(200, Math.min(640, inner - 2 * AISLE)),
      h: Math.max(200, height),
      zIndex: 0,
    };
    if (allowed(dance, result.room)) elements.push(dance);
  }
  elements.push(...result.placed);
  const placed = result.placed.length;
  return { elements, widthCm, heightCm, tables: placed, seats: placed * perTable };
}

/** Steps of one row a shaped hall may grow by to make room for every table. */
const MAX_GROWTH = 40;

const fits = (draft: ElementDraft, hall: HallSize): boolean =>
  outOfHall(
    {
      type: draft.type,
      x: draft.x,
      y: draft.y,
      w: draft.w ?? 0,
      h: draft.h ?? 0,
      rotation: draft.rotation ?? 0,
      seatCount: draft.seatCount ?? 0,
      shapeParams: DEFAULT_PARAMS[draft.type],
    },
    hall,
  ).length === 0;

/** Where the layout starts: below the top cuts when the stage would stand in one. */
function topOf(stage: ElementDraft, hall: HallSize, parts: readonly HallPart[] | undefined) {
  if (!parts?.length) return 0;
  const room = { ...hall, parts };
  if (fits(stage, room)) return 0;
  const shape = hallShape(room);
  return Math.max(0, ...shape.voids.filter((v) => v.minY <= 0).map((v) => v.maxY));
}
