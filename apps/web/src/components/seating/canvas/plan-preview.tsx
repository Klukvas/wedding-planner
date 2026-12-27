'use client';

import type { ElementDto, PlanDto } from '@wp/core/contracts/floor';
import { describeElement, rotatePoint, type Primitive } from '@wp/core/floor';
import { Spinner } from '@/components/ui/spinner';
import { memo } from 'react';
import { hallPath } from '@/lib/floor/hall-outline';
import { contentBox, drawOrder } from '@/lib/floor/scene';

const FILL: Record<string, string> = {
  table: 'fill-table stroke-table-line',
  joint: 'fill-none stroke-line',
  stage: 'fill-surface-sunken stroke-line-strong',
  dance_floor: 'fill-wall stroke-line-strong',
  bar: 'fill-surface-sunken stroke-line-strong',
  column: 'fill-line-strong stroke-line-strong',
  caption: 'fill-none stroke-none',
};

function Shape({ shape, taken }: { shape: Primitive; taken: boolean }) {
  if (shape.kind === 'text') return null;
  if (shape.kind === 'chair') {
    const look = taken ? 'fill-text stroke-text' : 'fill-surface stroke-control';
    return <circle cx={shape.cx} cy={shape.cy} r={shape.r} className={look} />;
  }
  return shape.kind === 'circle' ? (
    <circle cx={shape.cx} cy={shape.cy} r={shape.r} className={FILL[shape.role]} />
  ) : (
    <path d={shape.d} className={FILL[shape.role]} />
  );
}

/**
 * The plan as the server draws it: on screen with the first paint, until the canvas has painted.
 * It sits where the canvas will fit the plan, so nothing jumps.
 */
export const PlanPreview = memo(function PlanPreview({
  plan,
  elements,
  taken,
}: {
  plan: PlanDto;
  elements: Record<string, ElementDto>;
  /** Occupied chairs as `elementId:seatIndex`. */
  taken: ReadonlySet<string>;
}) {
  const box = contentBox(plan, elements);
  const preview = (
    <div
      data-testid="plan-preview"
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-6 top-6 bottom-18 max-md:hidden"
    >
      <svg
        viewBox={`${box.minX} ${box.minY} ${box.maxX - box.minX} ${box.maxY - box.minY}`}
        preserveAspectRatio="xMidYMid meet"
        className="size-full overflow-visible [&_*]:[vector-effect:non-scaling-stroke]"
      >
        <path d={hallPath(plan)} data-role="wall" className="fill-wall stroke-text stroke-2" />
        {drawOrder(elements).map((element) => {
          const drawing = describeElement(element);
          return (
            <g key={element.id}>
              <g transform={`translate(${drawing.x} ${drawing.y}) rotate(${drawing.rotation})`}>
                {drawing.shapes.map((shape, i) => (
                  <Shape
                    key={i}
                    shape={shape}
                    taken={shape.kind === 'chair' && taken.has(`${element.id}:${shape.index}`)}
                  />
                ))}
              </g>
              {drawing.shapes.map((shape, i) => {
                if (shape.kind !== 'text' || shape.role !== 'table-label') return null;
                // As on the canvas: centred, over the joint where two sections meet.
                const jointed = element.type === 'banquet' && shape.x !== 0;
                const at = rotatePoint({ x: jointed ? 0 : shape.x, y: shape.y }, drawing.rotation);
                return (
                  <g key={i}>
                    {jointed ? (
                      <rect
                        x={drawing.x + at.x - 28}
                        y={drawing.y + at.y - 20}
                        width={56}
                        height={40}
                        className="fill-table"
                      />
                    ) : null}
                    <text
                      x={drawing.x + at.x}
                      y={drawing.y + at.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={40}
                      className="fill-text font-display lining-nums"
                    >
                      {shape.text}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
    </div>
  );
  return (
    <>
      {preview}
      {/* A phone opens closer than this, so it only waits for the canvas. */}
      <p className="pointer-events-none absolute inset-0 flex items-center justify-center md:hidden">
        <Spinner />
      </p>
    </>
  );
});
