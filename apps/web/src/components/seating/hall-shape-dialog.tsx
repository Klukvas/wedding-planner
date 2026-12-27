'use client';

import { Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import type { PlanDto } from '@wp/core/contracts/floor';
import { HALL_LIMITS, isTableType, type HallPart } from '@wp/core/floor';
import { Button, buttonClass } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { IconButton } from '@/components/ui/icon-button';
import { hallShapeOf } from '@/lib/floor/hall-outline';
import { problemsOf } from '@/lib/floor/scene';
import { useEditor, useEngine } from './context';
import { fitOf, limitOf, spotsOf, type PartFit, type SpotId } from './hall-shape/spots';
import { HallShapePlan } from './hall-shape-plan';
import { NumberField } from './number-field';

type CutField = 'w' | 'h';
type AlcoveField = 'offset' | 'length' | 'depth';
type Field = CutField | AlcoveField;

/** Where focus goes once the list has caught up with an edit (council U4). */
type FocusGoal = { row: number } | 'spots' | null;

const meters = (cm: number) => Math.round(cm) / 100;
const centimetres = (m: number) => Math.round(m * 100);

function useTitle() {
  const t = useTranslations('seating.shape');
  return (part: HallPart) =>
    part.kind === 'cut'
      ? t('cutRow', { corner: t(`corners.${part.corner}`) })
      : t('alcoveRow', { wall: t(`walls.${part.side}`) });
}

function useFitText() {
  const t = useTranslations('seating.shape');
  const locale = useLocale();
  return (fit: PartFit): string | null => {
    if (fit.status === 'fits') return null;
    if (fit.status === 'dropped') return t('dropped');
    const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    const m = (cm: number) => number.format(meters(cm));
    const { part } = fit;
    const size =
      part.kind === 'cut'
        ? t('sizeCut', { w: m(part.w), h: m(part.h) })
        : t('sizeAlcove', { length: m(part.length), depth: m(part.depth), offset: m(part.offset) });
    return t('clamped', { size });
  };
}

/**
 * Says when a part was cut down or does not fit. The live region stays mounted, so the note is
 * read out when an edit brings it; the row's group also points at it for whoever enters later.
 */
function FitNote({ id, text }: { id: string; text: string | null }) {
  return (
    <div role="status">
      {text ? (
        <p id={id} className="mt-2 text-caption text-warn">
          {text}
        </p>
      ) : null}
    </div>
  );
}

function PartRow({
  part,
  index,
  fit,
  onEdit,
  onRemove,
}: {
  part: HallPart;
  index: number;
  fit: PartFit;
  onEdit: (index: number, field: Field, value: number, seen: number) => void;
  onRemove: (index: number) => void;
}) {
  const t = useTranslations('seating.shape');
  const units = useTranslations('seating.units');
  const title = useTitle()(part);
  const note = useFitText()(fit);
  const id = `hall-part-${index}`;
  const noteId = `${id}-note`;
  const field = (name: Field, label: string, value: number, min: number, max: number) => (
    <NumberField
      key={name}
      label={label}
      unit={units('m')}
      step={0.1}
      min={min / 100}
      max={max / 100}
      value={meters(value)}
      onCommit={(m, seen) => onEdit(index, name, centimetres(m), centimetres(seen))}
    />
  );
  const along = part.kind === 'annex' && (part.side === 'top' || part.side === 'bottom');
  return (
    <li data-part-index={index} className="rounded-m border border-line bg-surface-group p-3">
      <div role="group" aria-labelledby={id} aria-describedby={note ? noteId : undefined}>
        <div className="flex items-center justify-between gap-2">
          <p id={id} className="min-w-0 font-medium">
            {title}
          </p>
          <IconButton
            icon={Trash2}
            size="sm"
            label={t('remove', { name: title })}
            className="-my-1 pointer-coarse:size-11"
            onClick={() => onRemove(index)}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-small">
          {part.kind === 'cut' ? (
            <>
              {field('w', t('fields.width'), part.w, HALL_LIMITS.minCut, HALL_LIMITS.maxCm)}
              {field('h', t('fields.length'), part.h, HALL_LIMITS.minCut, HALL_LIMITS.maxCm)}
            </>
          ) : (
            <>
              {field(
                'offset',
                along ? t('fields.fromLeft') : t('fields.fromTop'),
                part.offset,
                0,
                HALL_LIMITS.maxCm,
              )}
              {field(
                'length',
                t('fields.length'),
                part.length,
                HALL_LIMITS.minAnnexLength,
                HALL_LIMITS.maxCm,
              )}
              {field(
                'depth',
                t('fields.depth'),
                part.depth,
                HALL_LIMITS.minAnnexDepth,
                HALL_LIMITS.maxAnnexDepth,
              )}
            </>
          )}
        </div>
        <FitNote id={noteId} text={note} />
      </div>
    </li>
  );
}

/** A copy of `parts` with one field of one part changed; null when that part is not there. */
function withField(parts: readonly HallPart[], index: number, field: Field, value: number) {
  const part = parts[index];
  if (!part || !(field in part)) return null;
  return parts.map((p, i) => (i === index ? ({ ...p, [field]: value } as HallPart) : p));
}

function HallShapeEditor() {
  const t = useTranslations('seating.shape');
  const { engine } = useEditor();
  const plan = useEngine((s) => s.plan);
  const elements = useEngine((s) => s.elements);
  const shape = hallShapeOf(plan);
  const parts = plan.parts;
  const spots = spotsOf(plan, shape);
  const problems = problemsOf(plan, elements);
  const behind = new Set(
    [...problems].flatMap(([id, kind]) =>
      kind === 'out' && elements[id] && isTableType(elements[id].type) ? [id] : [],
    ),
  );
  const limit = limitOf(parts);
  const list = useRef<HTMLOListElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const goal = useRef<FocusGoal>(null);

  // Runs once the list shows the edit that set the goal.
  useEffect(() => {
    const target = goal.current;
    goal.current = null;
    if (target === 'spots') {
      group.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    } else if (target) {
      const row = list.current?.querySelector(`[data-part-index="${target.row}"]`);
      row?.querySelector('input')?.focus();
    }
  }, [parts]);

  // Every edit starts from the parts the engine holds now, so a co-editor's change is kept (W2).
  const live = () => engine.state.plan.parts;
  const save = (next: HallPart[], seen: readonly HallPart[], merge?: string) =>
    engine.updatePlan({ parts: next }, { parts: [...seen] }, { merge });

  const add = (id: SpotId) => {
    const now: PlanDto = engine.state.plan;
    const part = spotsOf(now, hallShapeOf(now)).find((s) => s.id === id)?.part;
    if (!part) return;
    goal.current = { row: now.parts.length };
    save([...now.parts, part], parts);
  };
  const remove = (index: number) => {
    const now = live();
    if (!now[index]) return;
    goal.current = index < now.length - 1 ? { row: index } : 'spots';
    save(
      now.filter((_, i) => i !== index),
      parts,
    );
  };
  const edit = (index: number, field: Field, value: number, seenValue: number) => {
    const next = withField(live(), index, field, value);
    const seen = withField(parts, index, field, seenValue);
    if (next && seen) save(next, seen, `parts:${index}.${field}`);
  };

  return (
    <div className="grid gap-6 min-[768px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <HallShapePlan
          plan={plan}
          shape={shape}
          elements={elements}
          behind={behind}
          spots={spots}
          onAdd={add}
          groupRef={group}
        />
        <p role="status" className="mt-2 min-h-5 text-small text-warn">
          {behind.size > 0 ? t('behind', { count: behind.size }) : null}
        </p>
        {limit ? (
          <p className="mt-1 text-small text-text-muted">
            {t(limit === 'parts' ? 'limitParts' : 'limitAlcoves', {
              max: limit === 'parts' ? HALL_LIMITS.maxParts : HALL_LIMITS.maxAnnexes,
            })}
          </p>
        ) : null}
      </div>
      <div className="min-w-0">
        {parts.length === 0 ? (
          <p className="text-body text-text-secondary">{t('empty')}</p>
        ) : (
          <ol ref={list} aria-label={t('parts')} className="flex flex-col gap-3">
            {parts.map((part, index) => (
              <PartRow
                key={`${index}:${part.kind === 'cut' ? part.corner : part.side}`}
                part={part}
                index={index}
                fit={fitOf(shape, parts, index)}
                onEdit={edit}
                onRemove={remove}
              />
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

/** The "Hall shape" button of the context bar and the dialog it opens. */
export function HallShapeButton() {
  const t = useTranslations('seating');
  return (
    <Dialog
      size="wide"
      trigger={
        <button
          type="button"
          className={`${buttonClass({ size: 'sm' })} pointer-coarse:h-11`}
          data-testid="hall-shape"
        >
          {t('bar.hallShape')}
        </button>
      }
      title={t('shape.title')}
      description={t('shape.description')}
      footer={
        <DialogClose asChild>
          <Button variant="primary">{t('shape.done')}</Button>
        </DialogClose>
      }
    >
      <HallShapeEditor />
    </Dialog>
  );
}
