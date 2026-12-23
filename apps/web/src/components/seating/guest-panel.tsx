'use client';

import { ArrowLeft, TriangleAlert, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { SearchInput } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { groupGuests, isUnseated, tableOfGuest, type GuestGroup } from '@/lib/floor/guest-list';
import { fullName } from '@/lib/floor/scene';
import type { UiState } from '@/lib/floor/ui-store';
import { seatsNow } from '@/lib/floor/seating-actions';
import { useEditor, useElementName, useEngine, useUi } from './context';
import { CarryRow, useGuestMeta } from './guest-row';
import { RulesTab, useViolations, useViolationText } from './rules-tab';
import { SeatChooser, useSeatTitle } from './seat-chooser';
import { useSeatedSummary } from './top-bar';

function Section({
  title,
  note,
  action,
  children,
}: {
  title: ReactNode;
  note?: string | null;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="pt-2">
      <div className="flex min-h-8 items-center justify-between gap-2 border-b border-line px-2 pb-1">
        <div className="min-w-0">
          <h3 className="text-small font-medium break-words">{title}</h3>
          {note ? <p className="text-caption break-words text-text-muted">{note}</p> : null}
        </div>
        {action}
      </div>
      <ul>{children}</ul>
    </li>
  );
}

function Household({ group }: { group: GuestGroup }) {
  const t = useTranslations('seating.panel');
  const { engine, ui, canSeat } = useEditor();
  const carried = useUi((s) => s.carry?.householdId === group.householdId);
  if (group.members.length === 1) return <CarryRow guest={group.members[0]!} />;
  return (
    <Section
      title={group.name}
      note={group.members[0]?.groupName}
      action={
        canSeat ? (
          <Button
            size="xs"
            variant="quiet"
            aria-label={t('togetherName', { name: group.name })}
            aria-pressed={carried}
            onClick={() => {
              const guestIds = group.members.map((m) => m.id);
              const seen = seatsNow(engine.state, guestIds);
              ui.setState({
                carry: carried ? null : { guestIds, householdId: group.householdId, seen },
                seat: null,
              });
            }}
          >
            {t('together')}
          </Button>
        ) : null
      }
    >
      {group.members.map((guest) => (
        <CarryRow key={guest.id} guest={guest} />
      ))}
    </Section>
  );
}

/** Guests whose table was removed or shrunk. */
function LostSeats() {
  const t = useTranslations('seating.panel');
  const { engine, canSeat } = useEditor();
  const assignments = useEngine((s) => s.assignments);
  const guests = useEngine((s) => s.guests);
  const lost = Object.values(assignments).filter((a) => !a.seat && a.displacedFrom);
  if (lost.length === 0) return null;
  return (
    <section className="mb-2 rounded-l border border-warn/40 bg-warn-soft p-2">
      <h3 className="px-2 text-small font-medium text-warn">{t('lost', { count: lost.length })}</h3>
      <ul>
        {lost.map((a) => {
          const guest = guests[a.guestId];
          if (!guest) return null;
          const label = a.displacedFrom?.label;
          return (
            <CarryRow
              key={a.guestId}
              guest={guest}
              detail={label ? t('wasAt', { number: label }) : t('wasSeated')}
              trailing={
                canSeat ? (
                  <IconButton
                    size="sm"
                    icon={X}
                    label={t('dismiss', { name: fullName(guest) })}
                    onClick={() => engine.dismissLost(guest.id)}
                  />
                ) : null
              }
            />
          );
        })}
      </ul>
    </section>
  );
}

function DeclinedSeated() {
  const t = useTranslations('seating.panel');
  const { engine, canSeat } = useEditor();
  const assignments = useEngine((s) => s.assignments);
  const guests = useEngine((s) => s.guests);
  const declined = Object.values(assignments).filter(
    (a) => a.seat && guests[a.guestId]?.rsvp === 'declined',
  );
  if (declined.length === 0) return null;
  return (
    <section className="mb-2 rounded-l border border-danger/30 bg-danger-soft p-3">
      <p className="text-small text-danger">{t('declinedSeated', { count: declined.length })}</p>
      <p className="mt-0.5 text-caption text-text-secondary">
        {declined.map((a) => fullName(guests[a.guestId]!)).join(', ')}
      </p>
      {canSeat ? (
        <Button size="sm" className="mt-2" onClick={() => void engine.releaseDeclined()}>
          {t('release')}
        </Button>
      ) : null}
    </section>
  );
}

function UnseatedList({ query }: { query: string }) {
  const t = useTranslations('seating.panel');
  const locale = useLocale();
  const guests = useEngine((s) => s.guests);
  const households = useEngine((s) => s.households);
  const assignments = useEngine((s) => s.assignments);
  const groups = useMemo(
    () =>
      groupGuests(
        guests,
        households,
        (g) => isUnseated(g, assignments) && !assignments[g.id]?.displacedFrom,
        locale,
        query,
      ),
    [guests, households, assignments, locale, query],
  );
  const lost = Object.values(assignments).some((a) => !a.seat && a.displacedFrom);
  return (
    <div data-drop="unseated">
      <DeclinedSeated />
      <LostSeats />
      <ul>
        {groups.map((group) => (
          <Household key={group.householdId} group={group} />
        ))}
      </ul>
      {groups.length === 0 && !lost ? (
        <p className="px-2 py-3 text-small text-text-muted">
          {query ? t('noMatch') : Object.keys(guests).length === 0 ? t('noGuests') : t('allSeated')}
        </p>
      ) : null}
    </div>
  );
}

function AllList({ query }: { query: string }) {
  const t = useTranslations('seating.panel');
  const locale = useLocale();
  const { actions, ui } = useEditor();
  const guests = useEngine((s) => s.guests);
  const households = useEngine((s) => s.households);
  const assignments = useEngine((s) => s.assignments);
  const elements = useEngine((s) => s.elements);
  const elementName = useElementName();
  const meta = useGuestMeta();
  const groups = useMemo(
    () => groupGuests(guests, households, () => true, locale, query),
    [guests, households, locale, query],
  );
  return (
    <ul>
      {groups.map((group) => (
        <Section key={group.householdId} title={group.name}>
          {group.members.map((guest) => {
            const at = tableOfGuest(guest.id, assignments, elements);
            const where = at
              ? elementName(at.element)
              : guest.rsvp === 'declined'
                ? t('notComing')
                : t('noSeat');
            return (
              <li key={guest.id}>
                <button
                  type="button"
                  disabled={!at}
                  onClick={() => {
                    if (!at) return;
                    ui.setState({ selection: [at.element.id] });
                    actions.show(at.element.id);
                  }}
                  className="flex min-h-9 w-full items-center gap-2 rounded-m px-2 text-left enabled:hover:bg-surface-sunken max-md:min-h-11"
                >
                  <span className="min-w-0 flex-1 truncate" title={meta(guest) || undefined}>
                    {fullName(guest)}
                  </span>
                  <span className="shrink-0 text-caption text-text-muted tabular-nums">
                    {where}
                  </span>
                </button>
              </li>
            );
          })}
        </Section>
      ))}
    </ul>
  );
}

/** What is being carried and what to do with it; also the way out. */
export function CarryBanner() {
  const t = useTranslations('seating.panel');
  const { ui, phone } = useEditor();
  const carry = useUi((s) => s.carry);
  const guests = useEngine((s) => s.guests);
  if (!carry) return null;
  const names = carry.guestIds.flatMap((id) => (guests[id] ? [fullName(guests[id])] : []));
  return (
    <div
      role="status"
      className="flex min-w-0 items-center gap-2 rounded-l bg-accent-soft py-1.5 pr-1 pl-3 text-small text-accent-soft-text"
    >
      <p className="min-w-0 flex-1">
        <span className="block truncate font-medium">{names.join(', ')}</span>
        <span className="block text-caption">{phone ? t('tapPlace') : t('clickPlace')}</span>
      </p>
      <IconButton
        icon={X}
        label={t('putDown')}
        size="sm"
        onClick={() => ui.setState({ carry: null })}
      />
    </div>
  );
}

function Violations() {
  const { actions, ui } = useEditor();
  const violations = useViolations();
  const text = useViolationText();
  const first = violations[0];
  if (!first) return null;
  return (
    <button
      type="button"
      onClick={() => {
        const id = first.seats[0]?.elementId;
        if (id) actions.show(id);
        ui.setState({ tab: 'rules' });
      }}
      className="flex shrink-0 items-start gap-2 border-t border-line bg-danger-soft px-3 py-2.5 text-left text-caption text-danger"
    >
      <TriangleAlert size={14} aria-hidden="true" className="mt-px shrink-0" />
      <span>{text(first.ruleId)}</span>
    </button>
  );
}

/** The side of the editor where guests wait; turns into the chair chooser while one is chosen. */
export function GuestPanel({ header = true }: { header?: boolean }) {
  const t = useTranslations('seating.panel');
  const { ui } = useEditor();
  const tab = useUi((s) => s.tab);
  const seat = useUi((s) => s.seat);
  const rules = useEngine((s) => Object.keys(s.rules).length);
  const { seated, coming, unseated, free } = useSeatedSummary();
  const [query, setQuery] = useState('');
  const seatTitle = useSeatTitle(seat);

  if (seat && header) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-1 border-b border-line py-2 pr-2 pl-1">
          <IconButton
            icon={ArrowLeft}
            label={t('backToGuests')}
            onClick={() => ui.setState({ seat: null })}
          />
          <h2 className="min-w-0 truncate font-display text-display-s">{seatTitle}</h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <SeatChooser
            key={`${seat.elementId}:${seat.seatIndex}`}
            seat={seat}
            onDone={() => ui.setState({ seat: null })}
            onMove={(next) => ui.setState({ seat: next })}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid gap-2 border-b border-line p-3">
        {header ? (
          <div>
            <h2 className="font-display text-display-s tabular-nums">
              {unseated > 0 ? t('unseatedCount', { count: unseated }) : t('everyone')}
            </h2>
            <p className="text-caption text-text-muted tabular-nums">
              {t('summary', { seated, total: coming, free })}
            </p>
          </div>
        ) : (
          <p className="text-caption text-text-muted tabular-nums">
            {t('summary', { seated, total: coming, free })}
          </p>
        )}
        {tab === 'rules' ? null : (
          <SearchInput
            aria-label={t('search')}
            placeholder={t('search')}
            value={query}
            onValueChange={setQuery}
          />
        )}
        <Segmented<UiState['tab']>
          block
          label={t('views')}
          value={tab}
          onValueChange={(next) => ui.setState({ tab: next })}
          options={[
            { value: 'unseated', label: t('tabs.unseated') },
            { value: 'all', label: t('tabs.all') },
            {
              value: 'rules',
              label: rules > 0 ? t('tabs.rulesCount', { count: rules }) : t('tabs.rules'),
            },
          ]}
        />
        <CarryBanner />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5" tabIndex={-1}>
        {tab === 'unseated' ? <UnseatedList query={query} /> : null}
        {tab === 'all' ? <AllList query={query} /> : null}
        {tab === 'rules' ? (
          <div className="p-1.5">
            <RulesTab />
          </div>
        ) : null}
      </div>
      {tab === 'rules' ? null : <Violations />}
    </div>
  );
}
