import type { HallElement } from '@wp/core/contracts/halls';

const DIAMETER = 180;
/** Table, chairs on both sides and room to pass between neighbours. */
const PITCH = 320;

export const MIN_TABLE_SEATS = 6;
export const MAX_TABLE_SEATS = 12;

/** Round tables in even rows, centred; null when the room is too small for them. */
export function roundTableGrid(
  widthCm: number,
  heightCm: number,
  tables: number,
  seats: number,
): HallElement[] | null {
  if (tables === 0) return [];
  const fit = Math.floor(widthCm / PITCH);
  if (fit === 0) return null;
  // As square as the room allows.
  const columns = Math.min(
    fit,
    tables,
    Math.max(1, Math.round(Math.sqrt((tables * widthCm) / heightCm))),
  );
  let perRow = columns;
  if (Math.ceil(tables / perRow) * PITCH > heightCm) perRow = Math.min(fit, tables);
  const rows = Math.ceil(tables / perRow);
  if (rows * PITCH > heightCm) return null;
  const top = (heightCm - rows * PITCH) / 2;
  return Array.from({ length: tables }, (_, index) => {
    const row = Math.floor(index / perRow);
    const inRow = Math.min(perRow, tables - row * perRow);
    return {
      type: 'round',
      x: Math.round((widthCm - inRow * PITCH) / 2 + ((index % perRow) + 0.5) * PITCH),
      y: Math.round(top + (row + 0.5) * PITCH),
      rotation: 0,
      w: DIAMETER,
      h: DIAMETER,
      shapeParams: {},
      seatCount: seats,
      tableLabel: String(index + 1),
      text: null,
      locked: false,
      zIndex: 0,
    };
  });
}
