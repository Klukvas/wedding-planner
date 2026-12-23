import type { FinderEventDto } from '@wp/core/contracts/finder';

/** The hall with one table filled in: enough to walk to it, nothing about who else sits where. */
export function Hall({
  plan,
  tableId,
  label,
}: {
  plan: FinderEventDto['plan'];
  tableId: string;
  label: string;
}) {
  // Text is sized against the hall, so it stays readable when a large room fits a phone.
  const size = Math.max(plan.widthCm, plan.heightCm) / 26;
  // Tables pushed against or past a wall stay in view.
  const xs = [0, plan.widthCm, ...plan.tables.flatMap((t) => [t.x - size * 2, t.x + size * 2])];
  const ys = [0, plan.heightCm, ...plan.tables.flatMap((t) => [t.y - size * 2, t.y + size * 2])];
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${left} ${top} ${Math.max(...xs) - left} ${Math.max(...ys) - top}`}
      className="h-auto max-h-[60dvh] w-full rounded-l border border-line bg-surface p-1"
    >
      <rect
        width={plan.widthCm}
        height={plan.heightCm}
        fill="none"
        className="stroke-line-strong"
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
      {plan.tables.map((table) => {
        const chosen = table.id === tableId;
        return (
          <g key={table.id} data-chosen={chosen || undefined}>
            <g
              transform={`translate(${table.x} ${table.y}) rotate(${table.rotation})`}
              className={
                chosen ? 'fill-accent stroke-accent' : 'fill-surface-sunken stroke-control'
              }
            >
              {table.shapes.map((shape, i) =>
                shape.kind === 'circle' ? (
                  <circle
                    key={i}
                    cx={shape.cx}
                    cy={shape.cy}
                    r={shape.r}
                    strokeWidth={chosen ? 10 : 1}
                    vectorEffect="non-scaling-stroke"
                  />
                ) : shape.kind === 'path' ? (
                  <path
                    key={i}
                    d={shape.d}
                    strokeWidth={chosen ? 10 : 1}
                    vectorEffect="non-scaling-stroke"
                  />
                ) : null,
              )}
            </g>
            {table.label ? (
              <text
                x={table.x}
                y={table.y}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={chosen ? size * 1.25 : size}
                className={chosen ? 'fill-text-on-ink font-semibold' : 'fill-text-secondary'}
              >
                {table.label}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
