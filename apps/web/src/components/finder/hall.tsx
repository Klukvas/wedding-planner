import type { FinderEventDto } from '@wp/core/contracts/finder';
import type { Primitive } from '@wp/core/floor';
import { fitTableLabel, printTextWidth } from '@wp/core/print';
import { useTranslations } from 'next-intl';
import { hallPath, hallShapeOf } from '@/lib/floor/hall-outline';

const Outline = ({ shapes, width }: { shapes: Primitive[]; width: number }) =>
  shapes.map((shape, i) =>
    shape.kind === 'circle' ? (
      <circle
        key={i}
        cx={shape.cx}
        cy={shape.cy}
        r={shape.r}
        strokeWidth={width}
        vectorEffect="non-scaling-stroke"
      />
    ) : shape.kind === 'path' ? (
      <path key={i} d={shape.d} strokeWidth={width} vectorEffect="non-scaling-stroke" />
    ) : null,
  );

/**
 * The hall with one table filled in, and the stage, bar and entrance to walk by: nothing about
 * who else sits where.
 */
export function Hall({
  plan,
  tableId,
  label,
}: {
  plan: FinderEventDto['plan'];
  tableId: string;
  label: string;
}) {
  const t = useTranslations('finder');
  const hall = hallShapeOf(plan).box;
  // Text is sized against the hall, so it stays readable when a large room fits a phone.
  const size = Math.max(hall.maxX - hall.minX, hall.maxY - hall.minY) / 26;
  // Tables pushed against or past a wall stay in view.
  const points = [...plan.tables, ...plan.fixtures];
  const xs = [hall.minX, hall.maxX, ...points.flatMap((p) => [p.x - size * 2, p.x + size * 2])];
  const ys = [hall.minY, hall.maxY, ...points.flatMap((p) => [p.y - size * 2, p.y + size * 2])];
  // Room for the walls' own stroke at the edges.
  const [left, top] = [Math.min(...xs) - size / 4, Math.min(...ys) - size / 4];
  const [width, height] = [Math.max(...xs) + size / 4 - left, Math.max(...ys) + size / 4 - top];
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${left} ${top} ${width} ${height}`}
      className="h-auto max-h-[60dvh] w-full rounded-l border border-line bg-surface p-1"
    >
      <path
        d={hallPath(plan)}
        data-role="wall"
        fill="none"
        className="stroke-line-strong"
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
      {plan.fixtures.map((fixture, i) => {
        const name = fixture.type === 'column' ? null : t(`map.${fixture.type}`);
        // Shrunk to what it names, as far as a phone still reads it.
        const fontSize = name
          ? Math.max(size * 0.6, Math.min(size * 0.8, (fixture.w * 0.9) / printTextWidth(name, 1)))
          : 0;
        // A marker stands in the doorway; its word stays inside the walls.
        const half = name ? printTextWidth(name, fontSize) / 2 + size / 4 : 0;
        const x = Math.min(Math.max(fixture.x, hall.minX + half), hall.maxX - half);
        return (
          <g key={i} data-fixture={fixture.type}>
            <g
              transform={`translate(${fixture.x} ${fixture.y}) rotate(${fixture.rotation})`}
              className="fill-bg stroke-line-strong"
            >
              <Outline shapes={fixture.shapes} width={1} />
            </g>
            {name ? (
              <text
                x={x}
                y={fixture.y}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={fontSize}
                className="fill-text-muted"
              >
                {name}
              </text>
            ) : null}
          </g>
        );
      })}
      {plan.tables.map((table) => {
        const chosen = table.id === tableId;
        const fitted = table.label
          ? fitTableLabel(table.label, table.labelRoom, {
              max: chosen ? size * 1.25 : size,
              min: size * 0.55,
            })
          : null;
        // A cut word tells nothing here; the heading above the map has it whole.
        const fit = fitted?.lines.some((line) => line.endsWith('…')) ? null : fitted;
        return (
          <g key={table.id} data-chosen={chosen || undefined}>
            <g
              transform={`translate(${table.x} ${table.y}) rotate(${table.rotation})`}
              className={
                chosen ? 'fill-accent stroke-accent' : 'fill-surface-sunken stroke-control'
              }
            >
              <Outline shapes={table.shapes} width={chosen ? 10 : 1} />
            </g>
            {fit?.lines.map((line, row) => (
              <text
                key={row}
                x={table.labelAt.x}
                y={table.labelAt.y + (row - (fit.lines.length - 1) / 2) * fit.fontSize}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={fit.fontSize}
                className={chosen ? 'fill-text-on-ink font-semibold' : 'fill-text-secondary'}
              >
                {line}
              </text>
            ))}
          </g>
        );
      })}
    </svg>
  );
}
