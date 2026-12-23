import type { HallElement } from '@wp/core/contracts/halls';
import { describeElement, type Primitive, type ShapeRole } from '@wp/core/floor/draw';
import { cx } from '@/components/ui/cx';

const FILLS: Record<ShapeRole, string> = {
  table: 'fill-table stroke-table-line',
  joint: 'fill-none stroke-line',
  stage: 'fill-surface-sunken stroke-line-strong',
  dance_floor: 'fill-none stroke-line-strong',
  bar: 'fill-surface-sunken stroke-line-strong',
  column: 'fill-line-strong stroke-none',
  caption: 'fill-none stroke-none',
};

function Shape({ shape }: { shape: Primitive }) {
  if (shape.kind === 'chair') {
    return <circle cx={shape.cx} cy={shape.cy} r={shape.r * 0.8} className="fill-control" />;
  }
  if (shape.kind === 'circle') {
    return (
      <circle
        cx={shape.cx}
        cy={shape.cy}
        r={shape.r}
        className={FILLS[shape.role]}
        vectorEffect="non-scaling-stroke"
      />
    );
  }
  if (shape.kind === 'path') {
    return <path d={shape.d} className={FILLS[shape.role]} vectorEffect="non-scaling-stroke" />;
  }
  return null;
}

/** A hall seen from above, drawn from the same primitives as the editor and the PDF. */
export function HallThumbnail({
  widthCm,
  heightCm,
  elements,
  label,
  className,
}: {
  widthCm: number;
  heightCm: number;
  elements: readonly HallElement[];
  label: string;
  className?: string;
}) {
  const margin = Math.max(widthCm, heightCm) * 0.03;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${-margin} ${-margin} ${widthCm + margin * 2} ${heightCm + margin * 2}`}
      className={cx('block h-full w-full', className)}
    >
      <rect
        width={widthCm}
        height={heightCm}
        className="fill-wall stroke-control"
        vectorEffect="non-scaling-stroke"
      />
      {[...elements]
        .sort((a, b) => a.zIndex - b.zIndex)
        .map((element, index) => {
          const drawing = describeElement(element);
          return (
            <g
              key={index}
              transform={`translate(${drawing.x} ${drawing.y}) rotate(${drawing.rotation})`}
            >
              {drawing.shapes.map((shape, i) => (
                <Shape key={i} shape={shape} />
              ))}
            </g>
          );
        })}
    </svg>
  );
}
