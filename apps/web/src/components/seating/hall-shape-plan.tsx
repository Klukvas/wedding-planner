'use client';

import { Plus, Scissors } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import type { ElementDto, PlanDto } from '@wp/core/contracts/floor';
import { HALL_LIMITS, isTableType, type Box, type HallPart, type HallShape } from '@wp/core/floor';
import { cx } from '@/components/ui/cx';
import { Tooltip } from '@/components/ui/tooltip';
import {
  GUTTER,
  miniLayout,
  spotCentres,
  spotInDirection,
  SPOT_SIZE,
  type MiniLayout,
} from './hall-shape/layout';
import type { Spot, SpotBlock, SpotId } from './hall-shape/spots';

/** Hints open away from the hall, so they never cover what the button would add. */
const sideOf = (spot: Spot) =>
  spot.kind === 'wall'
    ? spot.side
    : spot.corner === 'nw' || spot.corner === 'ne'
      ? 'top'
      : 'bottom';

/** The limit a blocked label quotes, when it names one. */
const limitValues = (blocked: SpotBlock): { max: number } | Record<string, never> =>
  blocked === 'parts'
    ? { max: HALL_LIMITS.maxParts }
    : blocked === 'annexes'
      ? { max: HALL_LIMITS.maxAnnexes }
      : {};

/** The area a part takes, in hall centimetres, to show what a button would add. */
function areaOf(part: HallPart, plan: PlanDto): Box {
  if (part.kind === 'cut') {
    const west = part.corner === 'nw' || part.corner === 'sw';
    const north = part.corner === 'nw' || part.corner === 'ne';
    const minX = west ? 0 : plan.widthCm - part.w;
    const minY = north ? 0 : plan.heightCm - part.h;
    return { minX, minY, maxX: minX + part.w, maxY: minY + part.h };
  }
  const { side, offset, length, depth } = part;
  if (side === 'top') return { minX: offset, minY: -depth, maxX: offset + length, maxY: 0 };
  if (side === 'bottom') {
    return {
      minX: offset,
      minY: plan.heightCm,
      maxX: offset + length,
      maxY: plan.heightCm + depth,
    };
  }
  if (side === 'left') return { minX: -depth, minY: offset, maxX: 0, maxY: offset + length };
  return { minX: plan.widthCm, minY: offset, maxX: plan.widthCm + depth, maxY: offset + length };
}

function useWidth(target: RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = target.current;
    if (!node) return;
    // Also called once right away with the first size.
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, [target]);
  return width;
}

function Drawing({
  layout,
  shape,
  tables,
  behind,
}: {
  layout: MiniLayout;
  shape: HallShape;
  tables: readonly ElementDto[];
  behind: ReadonlySet<string>;
}) {
  const { toScreen } = layout;
  const outline = shape.outline.map(toScreen);
  const path = `M ${outline.map((p) => `${p.x} ${p.y}`).join(' L ')} Z`;
  return (
    <svg
      aria-hidden="true"
      width={layout.width}
      height={layout.height}
      className="absolute inset-0 overflow-visible"
    >
      <path d={path} className="fill-wall stroke-text-secondary" strokeWidth={1.5} />
      {tables.map((table) => {
        const p = toScreen({ x: table.x, y: table.y });
        const out = behind.has(table.id);
        return (
          <circle
            key={table.id}
            cx={p.x}
            cy={p.y}
            r={out ? 3.5 : 3}
            data-behind={out || undefined}
            className={out ? 'fill-warn' : 'fill-table-line opacity-50'}
          />
        );
      })}
    </svg>
  );
}

/**
 * What the button under the pointer or focus would add. Drawn over the buttons, since an alcove
 * reaches out into the gutter they stand in, and lets clicks through to them.
 */
function Preview({ layout, part, plan }: { layout: MiniLayout; part: HallPart; plan: PlanDto }) {
  const area = areaOf(part, plan);
  const from = layout.toScreen({ x: area.minX, y: area.minY });
  const to = layout.toScreen({ x: area.maxX, y: area.maxY });
  return (
    <svg
      aria-hidden="true"
      width={layout.width}
      height={layout.height}
      data-role="shape-preview"
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      <rect
        x={from.x}
        y={from.y}
        width={to.x - from.x}
        height={to.y - from.y}
        className="fill-accent-soft/60 stroke-accent"
        strokeWidth={1.5}
        strokeDasharray="4 3"
      />
    </svg>
  );
}

/**
 * The hall from above with a button at each corner and three along each wall. One tab stop for all
 * of them; an arrow key goes to the nearest button that way on screen.
 */
export function HallShapePlan({
  plan,
  shape,
  elements,
  behind,
  spots,
  onAdd,
  groupRef,
}: {
  plan: PlanDto;
  shape: HallShape;
  elements: Record<string, ElementDto>;
  behind: ReadonlySet<string>;
  spots: readonly Spot[];
  onAdd: (id: SpotId) => void;
  groupRef: Ref<HTMLDivElement>;
}) {
  const t = useTranslations('seating.shape');
  const box = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<SpotId, HTMLButtonElement>());
  const width = useWidth(box);
  const [active, setActive] = useState<SpotId>(() => (spots.find((s) => s.part) ?? spots[0]!).id);
  const [previewed, setPreviewed] = useState<SpotId | null>(null);
  const layout = width > 0 ? miniLayout(shape.box, width) : null;
  const centres = layout ? spotCentres(spots, layout, plan) : new Map();
  const tables = Object.values(elements).filter((e) => isTableType(e.type));
  const preview = spots.find((s) => s.id === previewed)?.part ?? null;

  const labelOf = (spot: Spot) => {
    if (spot.kind === 'corner') {
      const corner = t(`corners.${spot.corner}`);
      return spot.blocked
        ? t(`unavailable.${spot.blocked}`, { corner, ...limitValues(spot.blocked) })
        : t('cutCorner', { corner });
    }
    const wall = t(`walls.${spot.side}`);
    const across = spot.side === 'top' || spot.side === 'bottom' ? 'across' : 'down';
    const place = t(`places.${across}.${spot.place}`);
    return spot.blocked
      ? t(`unavailable.${spot.blocked}`, { wall, place, ...limitValues(spot.blocked) })
      : t('addAlcove', { wall, place });
  };

  const move = (event: KeyboardEvent) => {
    const id =
      event.key === 'Home'
        ? spots[0]?.id
        : event.key === 'End'
          ? spots.at(-1)?.id
          : event.key.startsWith('Arrow')
            ? (spotInDirection(centres, active, event.key) ?? active)
            : undefined;
    if (!id) return;
    event.preventDefault();
    setActive(id as SpotId);
    buttons.current.get(id as SpotId)?.focus();
  };

  return (
    <div
      ref={box}
      className="relative w-full min-w-62"
      style={{ height: layout?.height ?? 2 * GUTTER + 136 }}
    >
      {layout ? <Drawing layout={layout} shape={shape} tables={tables} behind={behind} /> : null}
      <div
        ref={groupRef}
        role="group"
        aria-label={t('spots')}
        tabIndex={-1}
        onKeyDown={move}
        className="outline-none"
      >
        {layout
          ? spots.map((spot) => {
              const centre = centres.get(spot.id)!;
              const label = labelOf(spot);
              const unavailable = !spot.part;
              const Icon = spot.kind === 'corner' ? Scissors : Plus;
              return (
                <Tooltip key={spot.id} content={label} side={sideOf(spot)}>
                  <button
                    ref={(node) => {
                      if (node) buttons.current.set(spot.id, node);
                      else buttons.current.delete(spot.id);
                    }}
                    type="button"
                    aria-label={label}
                    aria-disabled={unavailable || undefined}
                    tabIndex={spot.id === active ? 0 : -1}
                    data-spot={spot.id}
                    onFocus={() => {
                      setActive(spot.id);
                      setPreviewed(spot.id);
                    }}
                    onBlur={() => setPreviewed(null)}
                    onPointerEnter={() => setPreviewed(spot.id)}
                    onPointerLeave={() => setPreviewed(null)}
                    onClick={() => {
                      if (!unavailable) onAdd(spot.id);
                    }}
                    style={{
                      left: centre.x - SPOT_SIZE / 2,
                      top: centre.y - SPOT_SIZE / 2,
                      width: SPOT_SIZE,
                      height: SPOT_SIZE,
                    }}
                    className={cx(
                      'group absolute flex items-center justify-center rounded-m',
                      unavailable ? 'cursor-not-allowed' : 'cursor-pointer',
                    )}
                  >
                    <span
                      className={cx(
                        'flex size-8 items-center justify-center rounded-full border transition-colors duration-(--duration-press)',
                        unavailable
                          ? 'border-line bg-surface text-line-strong'
                          : 'border-line-strong bg-surface text-text-secondary group-hover:border-accent group-hover:bg-accent-soft group-hover:text-accent-soft-text',
                      )}
                    >
                      <Icon size={16} aria-hidden="true" />
                    </span>
                  </button>
                </Tooltip>
              );
            })
          : null}
      </div>
      {layout && preview ? <Preview layout={layout} part={preview} plan={plan} /> : null}
    </div>
  );
}
