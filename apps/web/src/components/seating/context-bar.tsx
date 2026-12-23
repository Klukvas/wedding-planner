'use client';

import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  ChevronLeft,
  ChevronRight,
  Copy,
  Lock,
  LockOpen,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import type { ElementDto } from '@wp/core/contracts/floor';
import { defaultSeats, isTableType, maxSeats, TABLE_TYPES, type Alignment } from '@wp/core/floor';
import { buttonClass } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { IconButton } from '@/components/ui/icon-button';
import { Menu, MenuItem, MenuLabel, MenuSeparator } from '@/components/ui/menu';
import { Select } from '@/components/ui/select';
import { Stepper } from '@/components/ui/stepper';
import { Tooltip } from '@/components/ui/tooltip';
import {
  align,
  distribute,
  rename,
  repeatedLabels,
  reshape,
  rotateElements,
  toggleLock,
} from '@/lib/floor/element-actions';
import { countTables } from '@/lib/floor/engine';
import { isReadOnlyTable } from '@/lib/floor/seating-actions';
import { useEditor, useEngine, useUi } from './context';
import { NumberField, useDraft } from './number-field';

const ALIGNMENTS: { mode: Alignment; icon: typeof Copy }[] = [
  { mode: 'left', icon: AlignStartVertical },
  { mode: 'centerX', icon: AlignCenterVertical },
  { mode: 'right', icon: AlignEndVertical },
  { mode: 'top', icon: AlignStartHorizontal },
  { mode: 'centerY', icon: AlignCenterHorizontal },
  { mode: 'bottom', icon: AlignEndHorizontal },
];

const TOUCH_STEPPER = 'pointer-coarse:h-11 pointer-coarse:[&>button]:w-11';

/** Table number or caption, applied on Enter or blur. */
function NameInput({ element }: { element: ElementDto }) {
  const t = useTranslations('seating');
  const { engine } = useEditor();
  const table = isTableType(element.type);
  const value = (table ? element.tableLabel : element.text) ?? '';
  const { draft, edit, cancel, commit } = useDraft(element, (text, seen) =>
    rename(engine, seen, text),
  );
  return (
    <label className="flex shrink-0 items-center gap-2 font-medium">
      <span className="whitespace-nowrap">{table ? t('table') : t(`types.${element.type}`)}</span>
      <input
        aria-label={table ? t('bar.number') : t('bar.caption')}
        value={draft?.text ?? value}
        maxLength={table ? 8 : 80}
        placeholder={table ? '—' : t(`types.${element.type}`)}
        onChange={(event) => edit(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            event.stopPropagation();
            cancel();
          }
        }}
        className={
          table
            ? 'h-8 w-12 rounded-m border border-line-strong bg-surface px-2 text-center font-medium tabular-nums max-md:h-11 pointer-coarse:h-11'
            : 'h-8 w-40 rounded-m border border-line-strong bg-surface px-2 font-normal max-md:h-11 pointer-coarse:h-11'
        }
      />
    </label>
  );
}

/** A number typed over a property of the element, applied to what the person was looking at. */
function SizeField({
  element,
  change,
  ...field
}: Omit<ComponentProps<typeof NumberField>, 'onCommit'> & {
  element: ElementDto;
  change: (value: number) => Parameters<typeof reshape>[2];
}) {
  const { engine } = useEditor();
  return (
    <NumberField
      {...field}
      onCommit={(value, replaced) => {
        const before = change(replaced);
        const shapeParams = { ...element.shapeParams, ...before.shapeParams };
        const seen = { ...element, ...before, shapeParams };
        reshape(engine, element.id, change(value), { seen });
      }}
    />
  );
}

function ShapeControls({ element }: { element: ElementDto }) {
  const t = useTranslations('seating');
  const { engine } = useEditor();
  const { id, type, w, h, shapeParams } = element;
  const set = (change: Parameters<typeof reshape>[2], merge?: string) =>
    reshape(engine, id, change, { merge });
  const table = isTableType(type);
  const unit = t('units.cm');
  return (
    <>
      {table ? (
        <Select
          aria-label={t('bar.shape')}
          className="w-44 shrink-0"
          value={type}
          onValueChange={(next) => set({ type: next as ElementDto['type'] })}
          options={TABLE_TYPES.map((value) => ({ value, label: t(`types.${value}`) }))}
        />
      ) : null}
      {table ? (
        <div className="flex shrink-0 items-center gap-2 text-text-muted">
          <span aria-hidden="true">{t('bar.seats')}</span>
          <Stepper
            className={TOUCH_STEPPER}
            label={t('bar.seats')}
            value={element.seatCount}
            min={0}
            max={maxSeats(element)}
            onValueChange={(seatCount) => set({ seatCount }, 'seats')}
          />
        </div>
      ) : null}
      {type === 'banquet' ? (
        <div className="flex shrink-0 items-center gap-2 text-text-muted">
          <span aria-hidden="true">{t('bar.modules')}</span>
          <Stepper
            className={TOUCH_STEPPER}
            label={t('bar.modules')}
            value={shapeParams.modules ?? 2}
            min={1}
            max={12}
            onValueChange={(modules) => {
              const each = w / (shapeParams.modules ?? 2);
              set({ shapeParams: { modules }, w: Math.round(each * modules) }, 'modules');
            }}
          />
        </div>
      ) : null}
      {type === 'round' || type === 'column' ? (
        <SizeField
          element={element}
          label={t('bar.diameter')}
          unit={unit}
          value={w}
          change={(d) => ({ w: d, h: d })}
        />
      ) : (
        <>
          <SizeField
            element={element}
            label={t('bar.width')}
            unit={unit}
            value={w}
            change={(value) => ({ w: value })}
          />
          <SizeField
            element={element}
            label={t('bar.depth')}
            unit={unit}
            value={h}
            change={(value) => ({ h: value })}
          />
        </>
      )}
      {type === 't' || type === 'u' ? (
        <SizeField
          element={element}
          label={t('bar.arm')}
          unit={unit}
          value={shapeParams.depth ?? 100}
          min={60}
          max={400}
          change={(depth) => ({ shapeParams: { depth } })}
        />
      ) : null}
      {table && type !== 'round' ? (
        <Checkbox
          label={t('bar.ends')}
          className="shrink-0 items-center whitespace-nowrap"
          checked={shapeParams.ends ?? false}
          onChange={(event) => {
            const ends = event.target.checked;
            const next = { ...element, shapeParams: { ...shapeParams, ends } };
            const wasDefault = element.seatCount === defaultSeats(element);
            set({
              shapeParams: { ends },
              seatCount: wasDefault ? defaultSeats(next) : element.seatCount,
            });
          }}
        />
      ) : null}
      {type === 'u' ? (
        <Checkbox
          label={t('bar.inner')}
          className="shrink-0 items-center whitespace-nowrap"
          checked={shapeParams.inner ?? false}
          onChange={(event) => set({ shapeParams: { inner: event.target.checked } })}
        />
      ) : null}
    </>
  );
}

function SelectionActions({
  ids,
  locked,
  onDuplicate,
  onDelete,
}: {
  ids: readonly string[];
  locked: boolean;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const t = useTranslations('seating.bar');
  const { engine, ui } = useEditor();
  const lockLabel = locked ? t('unlock') : t('lock');
  return (
    // Outside the scrolling row: what acts on the selection is never off the screen.
    <div className="flex shrink-0 items-center gap-0.5 border-l border-line px-2 [&>button]:pointer-coarse:size-11">
      <Tooltip content={t('duplicate')} shortcut="⌘D">
        <IconButton icon={Copy} label={t('duplicate')} onClick={onDuplicate} />
      </Tooltip>
      <Tooltip content={t('rotate')}>
        <IconButton
          icon={RotateCw}
          label={t('rotate')}
          disabled={locked}
          onClick={() => rotateElements(engine, ids, 45)}
        />
      </Tooltip>
      <Tooltip content={lockLabel} shortcut="⌘L">
        <IconButton
          icon={locked ? Lock : LockOpen}
          label={lockLabel}
          active={locked}
          onClick={() => toggleLock(engine, ids)}
        />
      </Tooltip>
      <Tooltip content={t('delete')} shortcut="⌫">
        <IconButton icon={Trash2} label={t('delete')} disabled={locked} onClick={onDelete} />
      </Tooltip>
      <Tooltip content={t('deselect')} shortcut="Esc">
        <IconButton icon={X} label={t('deselect')} onClick={() => ui.setState({ selection: [] })} />
      </Tooltip>
    </div>
  );
}

function HallControls() {
  const t = useTranslations('seating');
  const { engine } = useEditor();
  const plan = useEngine((s) => s.plan);
  const elements = useEngine((s) => s.elements);
  const repeated = repeatedLabels(elements);
  const meters = (value: number) => Math.round(value) / 100;
  const cm = (value: number) => Math.round(value * 100);
  return (
    <>
      <span className="shrink-0 font-medium">{t('bar.hall')}</span>
      <NumberField
        label={t('bar.width')}
        unit={t('units.m')}
        step={1}
        min={3}
        max={200}
        value={meters(plan.widthCm)}
        onCommit={(m, seen) => engine.updatePlan({ widthCm: cm(m) }, { widthCm: cm(seen) })}
      />
      <NumberField
        label={t('bar.length')}
        unit={t('units.m')}
        step={1}
        min={3}
        max={200}
        value={meters(plan.heightCm)}
        onCommit={(m, seen) => engine.updatePlan({ heightCm: cm(m) }, { heightCm: cm(seen) })}
      />
      <div className="flex shrink-0 items-center gap-2 text-text-muted">
        <span aria-hidden="true" className="whitespace-nowrap">
          {t('bar.gridStep')}
        </span>
        <Select
          aria-label={t('bar.gridStep')}
          className="w-24"
          value={String(plan.gridCm)}
          onValueChange={(value) => engine.updatePlan({ gridCm: Number(value) })}
          options={[10, 15, 20, 25].map((cm) => ({
            value: String(cm),
            label: `${cm} ${t('units.cm')}`,
          }))}
        />
      </div>
      {repeated.length > 0 ? (
        <p className="min-w-0 truncate text-warn">
          {t('bar.repeated', { numbers: repeated.join(', ') })}
        </p>
      ) : (
        <p className="ml-auto shrink-0 text-text-muted tabular-nums">
          {t('tables', { count: countTables(elements) })}
        </p>
      )}
    </>
  );
}

/** A row that can be wider than the screen, with a button that shows there is more and goes there. */
function ScrollRow({ children }: { children: ReactNode }) {
  const t = useTranslations('seating.bar');
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState<'ahead' | 'behind' | null>(null);
  const measure = useCallback(() => {
    const element = row.current;
    if (!element) return;
    const hidden = element.scrollWidth - element.clientWidth;
    setMore(hidden <= 1 ? null : element.scrollLeft < hidden - 1 ? 'ahead' : 'behind');
  }, []);
  // The content changes with the selection and with what a co-editor does.
  useLayoutEffect(measure);
  useEffect(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(row.current!);
    return () => observer.disconnect();
  }, [measure]);
  const go = () => {
    const element = row.current!;
    const left = more === 'ahead' ? element.scrollLeft + element.clientWidth * 0.8 : 0;
    element.scrollTo({ left });
  };
  return (
    <>
      <div
        ref={row}
        data-testid="context-properties"
        onScroll={measure}
        className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto px-3 [scrollbar-width:thin]"
      >
        {children}
      </div>
      {more ? (
        <IconButton
          icon={more === 'ahead' ? ChevronRight : ChevronLeft}
          label={more === 'ahead' ? t('more') : t('back')}
          className="self-center border border-line-strong bg-surface pointer-coarse:size-11"
          onClick={go}
        />
      ) : null}
    </>
  );
}

interface BarProps {
  onDuplicate: () => void;
  onDelete: () => void;
}

export function ContextBar(props: BarProps) {
  const selection = useUi((s) => s.selection);
  // A press on a table starts a drag, which must not wait for the controls of that table to
  // appear: they follow in a render that gives way to the pointer. Letting go shows at once,
  // as what was selected may be gone.
  const later = useDeferredValue(selection);
  return <BarContents {...props} selection={selection.length === 0 ? selection : later} />;
}

const BarContents = memo(function BarContents({
  onDuplicate,
  onDelete,
  selection,
}: BarProps & { selection: readonly string[] }) {
  const t = useTranslations('seating');
  const { engine, canBuild } = useEditor();
  // A proposal or a saved version has its own bar over the plan.
  const looking = useUi((s) => s.proposal !== null || s.preview !== null);
  const elements = useEngine((s) => s.elements);
  const readOnly = useEngine((s) => selection.some((id) => isReadOnlyTable(s, id)));
  const chosen = selection.flatMap((id) => elements[id] ?? []);
  const [first] = chosen;
  const repeated =
    chosen.length === 1 &&
    isTableType(first!.type) &&
    repeatedLabels(elements).includes(first!.tableLabel ?? '');
  const locked = chosen.length > 0 && chosen.every((e) => e.locked);

  return (
    <div
      className="flex h-12 shrink-0 border-b border-line bg-surface-group text-small max-md:h-14 pointer-coarse:h-14"
      data-testid="context-bar"
    >
      <ScrollRow key={selection.join()}>
        {looking ? null : !canBuild ? (
          <p className="truncate text-text-muted">{t('viewOnlyHall')}</p>
        ) : !first ? (
          <HallControls />
        ) : (
          <>
            {chosen.length === 1 ? (
              <>
                <NameInput key={first.id} element={first} />
                {repeated ? (
                  <p className="shrink-0 whitespace-nowrap text-warn">
                    {t('bar.repeatedOne', { number: first.tableLabel! })}
                  </p>
                ) : null}
                {readOnly ? (
                  <p className="truncate text-warn">{t('limit.readOnlyTable')}</p>
                ) : locked ? (
                  <p className="truncate text-text-muted">{t('bar.locked')}</p>
                ) : (
                  <ShapeControls key={`shape-${first.id}`} element={first} />
                )}
              </>
            ) : (
              <>
                <span className="shrink-0 font-medium tabular-nums">
                  {t('bar.selected', { count: chosen.length })}
                </span>
                <Menu
                  trigger={
                    <button type="button" className={buttonClass({ size: 'sm' })}>
                      {t('bar.arrange')}
                    </button>
                  }
                >
                  <MenuLabel>{t('bar.align')}</MenuLabel>
                  {ALIGNMENTS.map(({ mode, icon }) => (
                    <MenuItem
                      key={mode}
                      icon={icon}
                      onSelect={() => align(engine, selection, mode)}
                    >
                      {t(`bar.alignments.${mode}`)}
                    </MenuItem>
                  ))}
                  <MenuSeparator />
                  <MenuItem
                    icon={AlignHorizontalDistributeCenter}
                    disabled={chosen.length < 3}
                    onSelect={() => distribute(engine, selection, 'horizontal')}
                  >
                    {t('bar.distributeH')}
                  </MenuItem>
                  <MenuItem
                    icon={AlignVerticalDistributeCenter}
                    disabled={chosen.length < 3}
                    onSelect={() => distribute(engine, selection, 'vertical')}
                  >
                    {t('bar.distributeV')}
                  </MenuItem>
                </Menu>
              </>
            )}
          </>
        )}
      </ScrollRow>
      {!looking && canBuild && first ? (
        <SelectionActions
          ids={selection}
          locked={locked}
          onDuplicate={onDuplicate}
          onDelete={onDelete}
        />
      ) : null}
    </div>
  );
});
