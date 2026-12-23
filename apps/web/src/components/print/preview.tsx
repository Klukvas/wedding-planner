'use client';

import { FONT_WHITELIST, type FontKey } from '@wp/config/fonts';
import type { Locale } from '@wp/config/locales';
import type { PrintKind } from '@wp/core/contracts/print';
import type { FloorPayloadDto } from '@wp/core/contracts/floor';
import { describeElement, toPlan } from '@wp/core/floor';
import {
  PAPER_MM,
  PLAN_NAMES_UP_TO,
  placePlanLabels,
  planBox,
  planLabelSizes,
  planLayout,
  type PaperSize,
  type PrintTheme,
} from '@wp/core/print';
import { useTranslations } from 'next-intl';
import type { CSSProperties, ReactNode } from 'react';
import { longDate } from '@/lib/format';
import { attending, seatedTables, type PrintEvent, type SeatedTable } from './preview-data';

export interface PreviewProps {
  kind: PrintKind;
  event: PrintEvent | null;
  couple: [string, string];
  date: string;
  locale: Locale;
  theme: PrintTheme;
  paper: PaperSize;
  names: boolean;
  qr: boolean;
}

const fontFamily = (key: FontKey) => {
  const font = FONT_WHITELIST.find((f) => f.key === key)!;
  return `'${font.family}', ${font.fallback}`;
};

export const planElements = (floor: FloorPayloadDto) =>
  floor.elements.filter((e) => !e.deleted).sort((a, b) => a.zIndex - b.zIndex);

export const planSize = (floor: FloorPayloadDto) => ({
  widthCm: floor.plan.widthCm,
  heightCm: floor.plan.heightCm,
  elements: planElements(floor),
});

function Sheet({
  ratio,
  theme,
  children,
}: {
  ratio: number;
  theme: PrintTheme;
  children: ReactNode;
}) {
  return (
    <div
      // Paper is white on every screen, whatever surrounds it.
      className="mx-auto w-full overflow-hidden border border-line-strong shadow-lift"
      style={{
        aspectRatio: ratio,
        maxWidth: ratio < 1 ? '20rem' : undefined,
        background: '#fff',
        color: theme.ink,
        fontFamily: fontFamily(theme.text),
        containerType: 'inline-size',
      }}
    >
      {children}
    </div>
  );
}

const portrait = PAPER_MM.a4.width / PAPER_MM.a4.height;

function PlanSketch({ floor, props }: { floor: FloorPayloadDto; props: PreviewProps }) {
  const { theme, couple, paper, names } = props;
  const size = planSize(floor);
  const box = planBox(size);
  const layout = planLayout(box, paper);
  const tables = seatedTables(floor);
  const seats = new Map(
    tables.map((t) => [t.id, new Map(t.people.map((p) => [p.seat, p] as const))]),
  );
  const placed =
    names && layout.scale <= PLAN_NAMES_UP_TO
      ? placePlanLabels(size.elements, seats, { hall: size, ...planLabelSizes(layout.scale) })
      : { labels: [], numbered: new Set<string>() };
  const line = (mm: number) => (mm * layout.scale) / 10;
  return (
    <Sheet ratio={layout.page.width / layout.page.height} theme={theme}>
      <div className="flex h-full flex-col p-[3.5cqw]">
        <div
          className="flex items-baseline justify-between gap-2 border-b pb-[1cqw] leading-tight"
          style={{ borderColor: theme.ink }}
        >
          <span
            className="min-w-0 truncate text-[3.4cqw]"
            style={{ fontFamily: fontFamily(theme.display) }}
          >
            {couple.join(' & ')}
          </span>
          <span className="shrink-0 text-[2cqw] tabular-nums">1:{layout.scale}</span>
        </div>
        <svg
          viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
          className="mt-[1.5cqw] min-h-0 w-full flex-1"
          style={{ fontFamily: "'Golos Text', sans-serif", fill: theme.ink }}
        >
          <rect
            width={size.widthCm}
            height={size.heightCm}
            fill="none"
            stroke={theme.ink}
            strokeWidth={line(0.8)}
          />
          {size.elements.map((element) => {
            const { shapes } = describeElement(element);
            const seated = seats.get(element.id);
            return (
              <g key={element.id}>
                <g
                  transform={`translate(${element.x} ${element.y}) rotate(${element.rotation})`}
                  fill="none"
                  stroke={theme.ink}
                  strokeWidth={line(0.35)}
                >
                  {shapes.map((shape, i) =>
                    shape.kind === 'circle' ? (
                      <circle key={i} cx={shape.cx} cy={shape.cy} r={shape.r} />
                    ) : shape.kind === 'path' ? (
                      <path key={i} d={shape.d} />
                    ) : shape.kind === 'chair' ? (
                      <circle
                        key={i}
                        cx={shape.cx}
                        cy={shape.cy}
                        r={shape.r}
                        fill={seated?.has(shape.index) ? theme.rule : 'none'}
                      />
                    ) : null,
                  )}
                </g>
                {shapes.map((shape, i) => {
                  if (shape.kind !== 'text') return null;
                  const at = toPlan(element, shape);
                  const room = Math.min(element.w, element.h);
                  return (
                    <text
                      key={i}
                      x={at.x}
                      y={at.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={
                        shape.role === 'table-label'
                          ? Math.min(line(5.6), room * 0.62)
                          : Math.min(line(3), room * 0.5)
                      }
                    >
                      {shape.text}
                    </text>
                  );
                })}
              </g>
            );
          })}
          {placed.labels.map((label) => (
            <text
              key={`${label.elementId}:${label.seatIndex}`}
              x={label.x}
              y={label.y}
              fontSize={label.fontSize}
              textAnchor={label.align}
              dominantBaseline="central"
              transform={`rotate(${label.rotation} ${label.x} ${label.y})`}
            >
              {label.text}
            </text>
          ))}
        </svg>
      </div>
    </Sheet>
  );
}

const fullName = (p: { firstName: string; lastName?: string }) =>
  `${p.firstName} ${p.lastName ?? ''}`.trim();

function TableCardSketch({ table, props }: { table: SeatedTable; props: PreviewProps }) {
  const t = useTranslations('print');
  const { theme, couple, names, qr } = props;
  const frame: CSSProperties =
    theme.frame === 'rules'
      ? { borderBlock: `2px solid ${theme.ink}` }
      : {
          border: `${theme.frame === 'double' ? '3px double' : '1px solid'} ${theme.accent}`,
          borderRadius: theme.frame === 'arch' ? '50% 50% 0 0 / 28% 28% 0 0' : undefined,
        };
  return (
    <Sheet ratio={portrait} theme={theme}>
      <div className="h-full p-[6cqw]">
        <div
          className="flex h-full flex-col items-center px-[5cqw] py-[8cqw] text-center"
          style={frame}
        >
          <span className="text-[3.6cqw] tracking-[0.3em] uppercase">{t('document.table')}</span>
          <span
            className="text-[17cqw] leading-none"
            style={{ fontFamily: fontFamily(theme.display), color: theme.accent }}
          >
            {table.label}
          </span>
          {names ? (
            <ul className="mt-[5cqw] min-h-0 w-full flex-1 overflow-hidden text-[4.4cqw] leading-snug">
              {table.people.map((p) => (
                <li key={p.guestId} className="truncate">
                  {fullName(p)}
                </li>
              ))}
            </ul>
          ) : (
            <span className="flex-1" />
          )}
          <span
            className="mt-[4cqw] max-w-full truncate text-[5.4cqw]"
            style={{ fontFamily: fontFamily(theme.display) }}
          >
            {couple.join(' & ')}
          </span>
          {qr ? (
            <span
              className="mt-[3cqw] flex size-[18cqw] items-center justify-center border-2 border-dashed text-[4cqw]"
              style={{ borderColor: theme.ink }}
            >
              {t('qrMark')}
            </span>
          ) : null}
        </div>
      </div>
    </Sheet>
  );
}

function PlaceCardsSketch({ tables, props }: { tables: SeatedTable[]; props: PreviewProps }) {
  const t = useTranslations('print');
  const { theme } = props;
  const cards = tables.flatMap((table) => table.people.map((p) => ({ ...p, table: table.label })));
  return (
    <Sheet ratio={portrait} theme={theme}>
      <ul className="grid h-full grid-cols-2 grid-rows-4 p-[5cqw]">
        {cards.slice(0, 8).map((card) => (
          <li
            key={card.guestId}
            className="flex min-w-0 flex-col items-center justify-center border border-dashed px-[2cqw] text-center"
            style={{ borderColor: theme.rule }}
          >
            <span
              className="max-w-full text-[5cqw] leading-tight break-words"
              style={{ fontFamily: fontFamily(theme.display) }}
            >
              {fullName(card)}
            </span>
            {card.table ? (
              <span className="mt-[1cqw] text-[3cqw]" style={{ color: theme.accent }}>
                {t('document.tableShort', { table: card.table })}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

function Rows({
  title,
  rows,
  props,
}: {
  title: string;
  rows: { key: string; left: ReactNode; right: ReactNode }[];
  props: PreviewProps;
}) {
  const { theme, couple, date, locale } = props;
  return (
    <Sheet ratio={portrait} theme={theme}>
      <div className="flex h-full flex-col p-[8cqw]">
        <span
          className="text-[7cqw] leading-tight break-words"
          style={{ fontFamily: fontFamily(theme.display) }}
        >
          {couple.join(' & ')}
        </span>
        <span className="text-[3.4cqw]" style={{ color: theme.muted }}>
          {title} · {longDate(date, locale)}
        </span>
        <ul
          className="mt-[4cqw] min-h-0 flex-1 overflow-hidden border-t text-[3.8cqw]"
          style={{ borderColor: theme.ink }}
        >
          {rows.map((row) => (
            <li
              key={row.key}
              className="flex justify-between gap-[3cqw] border-b py-[1.6cqw]"
              style={{ borderColor: theme.rule }}
            >
              <span className="min-w-0 truncate">{row.left}</span>
              <span className="shrink-0 tabular-nums">{row.right}</span>
            </li>
          ))}
        </ul>
      </div>
    </Sheet>
  );
}

/** A sketch from the wedding's own data; the file itself is laid out by the server. */
export function Preview(props: PreviewProps) {
  const t = useTranslations('print');
  const { kind, event } = props;
  const floor = event?.floor ?? null;
  const tables = floor ? seatedTables(floor) : [];

  let sketch: ReactNode = null;
  if ((kind === 'floor_plan' || kind === 'print_package') && floor) {
    sketch = <PlanSketch floor={floor} props={props} />;
  } else if (kind === 'table_cards' && tables.some((table) => table.label)) {
    sketch = <TableCardSketch table={tables.find((table) => table.label)!} props={props} />;
  } else if (kind === 'place_cards' && tables.length > 0) {
    sketch = <PlaceCardsSketch tables={tables} props={props} />;
  } else if (kind === 'seating_list' && tables.length > 0) {
    const people = tables
      .flatMap((table) => table.people.map((p) => ({ ...p, table: table.label })))
      .sort((a, b) =>
        `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, props.locale),
      );
    sketch = (
      <Rows
        title={t('document.listTitle')}
        rows={people.slice(0, 18).map((p) => ({
          key: p.guestId,
          left: `${p.lastName} ${p.firstName}`.trim(),
          right: p.table,
        }))}
        props={props}
      />
    );
  } else if ((kind === 'kitchen_summary' || kind === 'kitchen_csv') && floor) {
    const coming = attending(floor);
    const of = (age: string) => coming.filter((g) => g.ageGroup === age).length;
    const rows = [
      { key: 'attending', left: t('document.attending'), right: coming.length },
      { key: 'adults', left: t('document.adults'), right: of('adult') },
      { key: 'teens', left: t('document.teens'), right: of('teen') },
      { key: 'children', left: t('document.children'), right: of('child') },
      { key: 'infants', left: t('document.infants'), right: of('infant') },
      ...tables.map((table) => ({
        key: table.id,
        left: table.label ? `${t('document.table')} ${table.label}` : t('document.unnamedTable'),
        right: table.people.length,
      })),
    ];
    sketch = <Rows title={t('document.kitchenTitle')} rows={rows.slice(0, 18)} props={props} />;
  } else if (kind === 'timeline' && event && event.timeline.length > 0) {
    sketch = (
      <Rows
        title={t('document.timelineTitle')}
        rows={event.timeline.slice(0, 16).map((item, i) => ({
          key: String(i),
          left: item.title,
          right: item.startTime,
        }))}
        props={props}
      />
    );
  }

  if (!sketch) {
    return (
      <p className="border border-dashed border-line-strong p-6 text-small text-text-muted">
        {t('previewNoData')}
      </p>
    );
  }
  return (
    <figure className="min-w-0">
      <div role="img" aria-label={t('previewLabel', { name: t(`kind.${kind}`) })}>
        {sketch}
      </div>
      <figcaption className="mt-3 text-caption text-text-muted">{t('previewNote')}</figcaption>
    </figure>
  );
}
