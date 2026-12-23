/** Ready-made halls for an empty plan: enough tables for the guest list, evenly set out. */
import { CHAIR_OFFSET_CM, CHAIR_SIZE_CM, defaultSeats, DEFAULT_PARAMS } from '@wp/core/floor';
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
  hall: { widthCm: number; heightCm: number };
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

  const columns = useWings ? 2 * wings : Math.min(fitColumns(hall.widthCm), tables);
  const rows = Math.ceil(tables / columns);
  const widthCm = Math.max(hall.widthCm, roundUp(2 * MARGIN + columns * pitchX));
  const heightCm = Math.max(hall.heightCm, roundUp(FRONT + rows * pitchY + MARGIN));

  const elements: ElementDraft[] = [
    {
      type: 'stage',
      x: widthCm / 2,
      y: MARGIN / 2 + STAGE.h / 2,
      w: STAGE.w,
      h: STAGE.h,
      text: input.stageText,
      zIndex: 0,
    },
  ];
  if (useWings) {
    const inner = widthCm - 2 * (MARGIN + wings * pitchX);
    const height = Math.min(600, rows * pitchY - AISLE);
    elements.push({
      type: 'dance_floor',
      x: widthCm / 2,
      y: FRONT + (rows * pitchY) / 2,
      w: Math.max(200, Math.min(640, inner - 2 * AISLE)),
      h: Math.max(200, height),
      zIndex: 0,
    });
  }

  const xOf = (column: number, inRow: number) => {
    if (useWings) {
      return column < wings
        ? MARGIN + pitchX * (column + 0.5)
        : widthCm - MARGIN - pitchX * (columns - column - 0.5);
    }
    // A short last row is centred.
    return widthCm / 2 + (column - (inRow - 1) / 2) * pitchX;
  };
  for (let i = 0; i < tables; i += 1) {
    const row = Math.floor(i / columns);
    const inRow = Math.min(columns, tables - row * columns);
    elements.push({
      type: kind,
      x: Math.round(xOf(i % columns, inRow)),
      y: Math.round(FRONT + pitchY * (row + 0.5)),
      w: size.w,
      h: size.h,
      seatCount: perTable,
      tableLabel: String(i + 1),
      zIndex: i + 1,
    });
  }
  return { elements, widthCm, heightCm, tables, seats: tables * perTable };
}
