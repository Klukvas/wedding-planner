'use client';

/**
 * The plan as text: every table and every chair, reachable by keyboard and read by screen
 * readers. An equal way to seat guests, not a fallback.
 */
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import type { SeatRef } from '@wp/core/seating';
import { Button } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { Dialog } from '@/components/ui/dialog';
import { Sheet } from '@/components/ui/sheet';
import { fullName, occupancyOf, problemsOf, tablesByNumber } from '@/lib/floor/scene';
import { freeSeats, isReadOnlyTable } from '@/lib/floor/seating-actions';
import { useEditor, useElementName, useEngine, useUi } from './context';
import { CarryBanner } from './guest-panel';
import { useViolations, useViolationText } from './rules-tab';
import { SeatChooser, useSeatTitle } from './seat-chooser';

export function TableList() {
  const t = useTranslations('seating.list');
  const locale = useLocale();
  const marks = useTranslations('seating.marks');
  const { engine, ui, actions, canSeat, compact } = useEditor();
  const state = useEngine((s) => s);
  const carry = useUi((s) => s.carry);
  const elementName = useElementName();
  const violations = useViolations();
  const violationText = useViolationText();
  const [choosing, setChoosing] = useState<SeatRef | null>(null);
  const title = useSeatTitle(choosing);
  const tables = tablesByNumber(state.elements, locale);
  const occupancy = occupancyOf({ guests: state.guests, assignments: state.assignments });
  const problems = problemsOf(state.plan, state.elements);

  const place = (target: { elementId: string; seatIndex?: number }) => {
    if (!carry) return;
    if (actions.seat(carry.guestIds, target, carry.seen)) ui.setState({ carry: null });
  };
  const close = (open: boolean) => {
    if (open || !choosing) return;
    setChoosing(null);
    focusSeat(choosing);
  };
  const chooser = choosing ? (
    <SeatChooser
      key={`${choosing.elementId}:${choosing.seatIndex}`}
      seat={choosing}
      onDone={() => close(false)}
      onMove={setChoosing}
      autoFocus={!compact}
    />
  ) : null;

  // A guest picked up in the chooser is put down on the list, which the dialog covers.
  useEffect(
    () =>
      ui.subscribe((now, before) => {
        if (now.carry && !before.carry) setChoosing(null);
      }),
    [ui],
  );

  return (
    <section
      aria-labelledby="table-list-title"
      data-testid="table-list"
      // With no button inside, the keyboard needs the list itself to scroll it.
      tabIndex={canSeat ? undefined : 0}
      className="absolute inset-0 overflow-y-auto bg-bg px-4 py-4 md:px-6"
    >
      <h2 id="table-list-title" className="font-display text-display-s">
        {t('title')}
      </h2>
      {engine.adapter.seating ? (
        <p className="mt-1 max-w-xl text-small text-text-muted">{t('hint')}</p>
      ) : null}
      {carry ? (
        <div className="sticky top-0 z-10 mt-3 max-w-xl">
          <CarryBanner />
        </div>
      ) : null}
      {tables.length === 0 ? (
        <p className="mt-4 text-small text-text-muted">{t('noTables')}</p>
      ) : null}
      <div className="mt-4 grid items-start gap-4 md:grid-cols-2 lg:grid-cols-3">
        {tables.map((table) => {
          const seats = occupancy.get(table.id);
          const readOnly = isReadOnlyTable(state, table.id);
          const name = elementName(table);
          const broken = violations.filter((v) => v.seats.some((s) => s.elementId === table.id));
          const problem = problems.get(table.id);
          return (
            <section
              key={table.id}
              aria-labelledby={`table-${table.id}`}
              className="rounded-l border border-line bg-surface"
            >
              <div className="flex min-h-12 items-center gap-2 border-b border-line px-3 py-1.5">
                <h3 id={`table-${table.id}`} className="font-display text-display-s">
                  {name}
                </h3>
                <span className="text-caption text-text-muted tabular-nums">
                  {t('count', {
                    taken: table.seatCount - freeSeats(state, table),
                    total: table.seatCount,
                  })}
                </span>
                {carry && canSeat && !readOnly ? (
                  <Button
                    size="xs"
                    className="ml-auto"
                    onClick={() => place({ elementId: table.id })}
                  >
                    {t('seatHere')}
                  </Button>
                ) : null}
              </div>
              {readOnly ? (
                <p className="px-3 py-2 text-caption text-warn">{t('readOnly')}</p>
              ) : null}
              {problem ? (
                <p className="px-3 py-2 text-caption text-warn">{marks(problem)}</p>
              ) : null}
              {broken.map((violation) => (
                <p
                  key={violation.ruleId}
                  className="bg-danger-soft px-3 py-2 text-caption text-danger"
                >
                  {violationText(violation.ruleId)}
                </p>
              ))}
              <ol className="px-3">
                {Array.from({ length: table.seatCount }, (_, seatIndex) => {
                  const occupant = seats?.get(seatIndex);
                  const label = t('seatLabel', { table: name, seat: seatIndex + 1 });
                  return (
                    <li
                      key={seatIndex}
                      className="flex min-h-10 items-center gap-2 border-b border-line last:border-b-0 max-md:min-h-12"
                    >
                      <span className="w-6 shrink-0 text-caption text-text-muted tabular-nums">
                        <span className="sr-only">{t('seatWord')} </span>
                        {seatIndex + 1}
                      </span>
                      <span
                        className={cx(
                          'min-w-0 flex-1 py-1 break-words',
                          !occupant && 'text-text-muted',
                          occupant?.declined && 'text-danger line-through',
                        )}
                      >
                        {occupant ? fullName(occupant) : t('free')}
                      </span>
                      {canSeat && !readOnly ? (
                        occupant ? (
                          <Button
                            size="xs"
                            variant="quiet"
                            data-seat={`${table.id}:${seatIndex}`}
                            aria-label={t('changeAt', { name: fullName(occupant), place: label })}
                            onClick={() => setChoosing({ elementId: table.id, seatIndex })}
                          >
                            {t('change')}
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant="quiet"
                            data-seat={`${table.id}:${seatIndex}`}
                            aria-label={t('seatAt', { place: label })}
                            onClick={() =>
                              carry
                                ? place({ elementId: table.id, seatIndex })
                                : setChoosing({ elementId: table.id, seatIndex })
                            }
                          >
                            {t('seat')}
                          </Button>
                        )
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })}
      </div>
      {compact ? (
        <Sheet title={title} open={choosing !== null} onOpenChange={close} height="full">
          {chooser}
        </Sheet>
      ) : (
        <Dialog title={title} open={choosing !== null} onOpenChange={close}>
          <div className="max-h-[60dvh] overflow-y-auto px-0.5">{chooser}</div>
        </Dialog>
      )}
      <span className="sr-only">{engine.state.pending > 0 ? t('saving') : ''}</span>
    </section>
  );
}

/**
 * Back to the chair's button once the dialog is gone: it was opened without a trigger, so it
 * has nowhere to return the focus to by itself.
 */
function focusSeat({ elementId, seatIndex }: SeatRef): void {
  const wait = () => {
    if (document.querySelector('[role="dialog"]')) return void requestAnimationFrame(wait);
    setTimeout(() =>
      document.querySelector<HTMLElement>(`[data-seat="${elementId}:${seatIndex}"]`)?.focus(),
    );
  };
  requestAnimationFrame(wait);
}
