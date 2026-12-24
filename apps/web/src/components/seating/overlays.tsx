'use client';

/** What floats over the plan: zoom, the legend, a proposal or an old version being looked at. */
import { Maximize, Minus, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { countTables } from '@/lib/floor/engine';
import { fullName } from '@/lib/floor/scene';
import { REFERENCE_SCALE } from '@/lib/floor/view';
import { useEditor, useEngine, useUi } from './context';

export function ZoomControls({ zoom }: { zoom: StoreApi<number> }) {
  const scale = useStore(zoom);
  const t = useTranslations('seating.zoom');
  const { canvas } = useEditor();
  const percent = Math.round((scale / REFERENCE_SCALE) * 100);
  return (
    <div className="absolute right-3 bottom-3 flex items-center rounded-l border border-line-strong bg-surface p-0.5 shadow-lift">
      <IconButton
        size="sm"
        icon={Minus}
        label={t('out')}
        onClick={() => canvas.current?.zoomBy(0.8)}
      />
      <button
        type="button"
        onClick={() => canvas.current?.zoomTo(REFERENCE_SCALE)}
        aria-label={t('reset', { percent })}
        className="h-8 w-14 rounded-m text-caption tabular-nums hover:bg-surface-sunken max-md:h-11"
      >
        {percent}&nbsp;%
      </button>
      <IconButton
        size="sm"
        icon={Plus}
        label={t('in')}
        onClick={() => canvas.current?.zoomBy(1.25)}
      />
      <IconButton
        size="sm"
        icon={Maximize}
        label={t('fit')}
        onClick={() => canvas.current?.fit()}
      />
    </div>
  );
}

export function Legend() {
  const t = useTranslations('seating.legend');
  const { engine } = useEditor();
  const tables = useEngine((s) => countTables(s.elements));
  const grid = useEngine((s) => s.plan.gridCm);
  return (
    <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-l border border-line bg-surface px-3 py-1.5 text-caption text-text-muted max-md:hidden">
      {engine.adapter.seating ? (
        <>
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2.5 rounded-full bg-text" />
            {t('taken')}
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2.5 rounded-full border border-line-control" />
            {t('free')}
          </span>
        </>
      ) : null}
      <span className="tabular-nums">{t('summary', { tables, grid })}</span>
    </div>
  );
}

function Bar({ children, label }: { children: React.ReactNode; label: string }) {
  const ref = useRef<HTMLElement>(null);
  // It takes over from the control that opened it, which is disabled or gone by now.
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label={label}
      className="absolute inset-x-3 bottom-16 mx-auto max-w-160 rounded-xl border border-line-strong bg-surface p-3 shadow-lift md:p-4 lg:bottom-4 lg:w-fit lg:min-w-120"
    >
      {children}
    </section>
  );
}

export function ProposalBar() {
  const t = useTranslations('seating.autoseat');
  const { engine, ui, actions } = useEditor();
  const proposal = useUi((s) => s.proposal);
  const guests = useEngine((s) => s.guests);
  const households = useEngine((s) => s.households);
  const rules = useEngine((s) => s.rules);
  const [details, setDetails] = useState(false);
  if (!proposal) return null;
  const placed = proposal.ops.filter((op) => op.to).length;
  const names = (ids: readonly string[]) =>
    ids.flatMap((id) => (guests[id] ? [fullName(guests[id])] : [])).join(', ');
  const problems = proposal.unseated.length + proposal.unmet.length;
  const apply = () => {
    const applied = engine.applyProposal(proposal.ops, proposal.revision);
    ui.setState({ proposal: null });
    if (applied !== null) actions.announce(t('applied', { count: placed }));
  };
  return (
    <Bar label={t('title')}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-display text-display-s">{t('title')}</p>
          <p className="text-small text-text-secondary tabular-nums" role="status">
            {placed > 0 ? t('placed', { count: placed }) : t('nothing')}
            {proposal.unseated.length > 0
              ? ` · ${t('left', { count: proposal.unseated.length })}`
              : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {problems > 0 ? (
            <Button variant="quiet" aria-expanded={details} onClick={() => setDetails(!details)}>
              {t('why')}
            </Button>
          ) : null}
          <Button onClick={() => ui.setState({ proposal: null })}>{t('cancel')}</Button>
          {placed > 0 ? (
            <Button variant="primary" onClick={apply}>
              {t('apply')}
            </Button>
          ) : null}
        </div>
      </div>
      {details && problems > 0 ? (
        <ul className="mt-3 max-h-40 overflow-y-auto border-t border-line pt-2 text-small">
          {proposal.unseated.map((item) => (
            <li key={item.guestId} className="flex justify-between gap-4 py-1">
              <span className="truncate">{names([item.guestId])}</span>
              <span className="shrink-0 text-text-muted">{t(`reasons.${item.reason}`)}</span>
            </li>
          ))}
          {proposal.unmet.map((item) => (
            <li key={item.kind === 'together' ? item.ruleId : item.householdId} className="py-1">
              {item.kind === 'household'
                ? t('splitHousehold', {
                    name: households[item.householdId] ?? names(item.guestIds),
                  })
                : t('splitRule', {
                    names: names(item.guestIds) || (rules[item.ruleId] ? '' : '—'),
                  })}
            </li>
          ))}
        </ul>
      ) : null}
    </Bar>
  );
}

export function PreviewBar({ onRestore }: { onRestore: () => void }) {
  const t = useTranslations('seating.versions');
  const { ui, engine } = useEditor();
  const preview = useUi((s) => s.preview);
  const canWrite = useEngine(() => engine.state.canWrite);
  if (!preview) return null;
  const missing = preview.missingGuestIds.length;
  return (
    <Bar label={t('previewTitle')}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-display-s">
            {preview.name ?? t(`reasons.${preview.reason}`)}
          </p>
          <p className="text-small text-text-secondary">
            {missing > 0 ? t('missing', { count: missing }) : t('previewHint')}
          </p>
        </div>
        <Button onClick={() => ui.setState({ preview: null })}>{t('closePreview')}</Button>
        {canWrite ? (
          <Button variant="primary" onClick={onRestore}>
            {t('restore')}
          </Button>
        ) : null}
      </div>
    </Bar>
  );
}

/** The full name of whoever sits on the chair under the pointer. */
export function SeatTooltip({ at, name }: { at: { x: number; y: number }; name: string }) {
  return (
    <div
      role="tooltip"
      data-testid="seat-tooltip"
      // Positioned on the chair, so it has to be an inline style.
      style={{ left: at.x, top: at.y - 18 }}
      className="pointer-events-none fixed z-40 -translate-x-1/2 -translate-y-full rounded-s bg-text px-2 py-1 text-caption whitespace-nowrap text-text-on-ink shadow-lift"
    >
      {name}
    </div>
  );
}
