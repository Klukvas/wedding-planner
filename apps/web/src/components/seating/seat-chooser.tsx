'use client';

import { ArrowRightLeft, UserMinus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import type { SeatRef } from '@wp/core/seating';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/input';
import { groupGuests, isUnseated, matchesGuest, tableOfGuest } from '@/lib/floor/guest-list';
import { fullName } from '@/lib/floor/scene';
import { freeSeats, guestAt, isReadOnlyTable, seatsNow } from '@/lib/floor/seating-actions';
import { useEditor, useElementName, useEngine } from './context';
import { useGuestMeta } from './guest-row';

const RESULTS = 40;

/** "Стіл 12, місце 9" */
export function useSeatTitle(seat: SeatRef | null): string {
  const t = useTranslations('seating.chooser');
  const name = useElementName();
  const element = useEngine((s) => (seat ? s.elements[seat.elementId] : undefined));
  if (!seat || !element) return '';
  return t('title', { table: name(element), seat: seat.seatIndex + 1 });
}

/** Who sits on this chair, and whom to seat there. */
export function SeatChooser({
  seat,
  onDone,
  onMove,
  autoFocus = false,
}: {
  seat: SeatRef;
  /** The chooser has nothing more to ask. */
  onDone: () => void;
  /** On to another chair of the same table. */
  onMove: (seat: SeatRef) => void;
  autoFocus?: boolean;
}) {
  const t = useTranslations('seating.chooser');
  const { engine, ui, actions, canSeat } = useEditor();
  const [query, setQuery] = useState('');
  const element = useEngine((s) => s.elements[seat.elementId]);
  const guests = useEngine((s) => s.guests);
  const households = useEngine((s) => s.households);
  const assignments = useEngine((s) => s.assignments);
  const locked = useEngine((s) => isReadOnlyTable(s, seat.elementId));
  const free = useEngine((s) => (element ? freeSeats(s, element) : 0));
  const occupantId = useEngine((s) => guestAt(s, seat));
  const occupant = occupantId ? guests[occupantId] : undefined;
  const meta = useGuestMeta();
  const elementName = useElementName();
  const locale = useLocale();

  const groups = useMemo(
    () => groupGuests(guests, households, (g) => isUnseated(g, assignments), locale, query),
    [guests, households, assignments, locale, query],
  );
  // With a query, guests of other tables show too: picking one moves them here.
  const seated = useMemo(
    () =>
      query.trim() === ''
        ? []
        : Object.values(guests).filter(
            (g) =>
              g.id !== occupantId &&
              assignments[g.id]?.seat &&
              matchesGuest(g, households[g.householdId] ?? '', query),
          ),
    [guests, households, assignments, query, occupantId],
  );

  if (!element) return null;

  /** Moves on to the next free chair of the table, so a row of guests takes a few taps. */
  const next = () => {
    const state = engine.state;
    for (let step = 1; step < element.seatCount; step += 1) {
      const candidate = {
        elementId: element.id,
        seatIndex: (seat.seatIndex + step) % element.seatCount,
      };
      if (!guestAt(state, candidate)) return onMove(candidate);
    }
    onDone();
  };
  const put = (guestIds: string[], seatIndex: number | undefined) => {
    if (!actions.seat(guestIds, { elementId: element.id, seatIndex })) return;
    setQuery('');
    next();
  };

  const families = groups.filter((g) => g.members.length > 1);
  const singles = groups.flatMap((g) => g.members).slice(0, RESULTS);

  return (
    // Without a bounded column a long family line widens the panel past its own buttons.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <p className="text-small text-text-muted tabular-nums">
        {t('taken', { taken: element.seatCount - free, total: element.seatCount })}
      </p>
      {occupant ? (
        <div className="rounded-l border border-line-strong p-3">
          <p className="font-medium">{fullName(occupant)}</p>
          {meta(occupant) ? <p className="text-caption text-text-muted">{meta(occupant)}</p> : null}
          {canSeat && !locked ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                size="sm"
                icon={ArrowRightLeft}
                onClick={() => {
                  const seen = seatsNow(engine.state, [occupant.id]);
                  ui.setState({ carry: { guestIds: [occupant.id], seen }, seat: null });
                }}
              >
                {t('move')}
              </Button>
              <Button size="sm" icon={UserMinus} onClick={() => actions.unseat([occupant.id])}>
                {t('unseat')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {locked ? <p className="text-small text-warn">{t('readOnlyTable')}</p> : null}

      {canSeat && !locked ? (
        <>
          <SearchInput
            aria-label={occupant ? t('replace') : t('who')}
            placeholder={occupant ? t('replace') : t('who')}
            value={query}
            onValueChange={setQuery}
            autoFocus={autoFocus}
          />
          <ul className="grid grid-cols-[minmax(0,1fr)]">
            {!occupant &&
              families.map((family) => (
                <li
                  key={family.householdId}
                  className="flex items-center gap-2 border-b border-line py-1.5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium break-words">{family.name}</span>
                    <span className="block truncate text-caption text-text-muted">
                      {family.members.map((m) => m.firstName).join(', ')}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    aria-label={t('togetherName', {
                      count: family.members.length,
                      name: family.name,
                    })}
                    disabled={family.members.length > free}
                    onClick={() =>
                      put(
                        family.members.map((m) => m.id),
                        undefined,
                      )
                    }
                  >
                    {t('together', { count: family.members.length })}
                  </Button>
                </li>
              ))}
            {[...singles, ...seated].map((guest) => {
              const at = tableOfGuest(guest.id, assignments, engine.state.elements);
              return (
                <li key={guest.id} className="flex items-center gap-2 border-b border-line py-1.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{fullName(guest)}</span>
                    <span className="block truncate text-caption text-text-muted">
                      {at ? t('nowAt', { table: elementName(at.element) }) : meta(guest)}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    aria-label={t('seatName', { name: fullName(guest) })}
                    onClick={() => put([guest.id], seat.seatIndex)}
                  >
                    {t('seat')}
                  </Button>
                </li>
              );
            })}
          </ul>
          {singles.length + seated.length === 0 ? (
            <p className="text-small text-text-muted">
              {query ? t('noMatch') : t('everyoneSeated')}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
