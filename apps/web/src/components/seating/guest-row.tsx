'use client';

import { Armchair, Check, Clock, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, type PointerEvent, type ReactNode } from 'react';
import type { SeatingGuestDto } from '@wp/core/contracts/floor';
import { cx } from '@/components/ui/cx';
import { fullName } from '@/lib/floor/scene';
import { seatsNow } from '@/lib/floor/seating-actions';
import { useEditor, useUi } from './context';

/** "дитина · плюс один · ще не відповів" */
export function useGuestMeta(): (guest: SeatingGuestDto) => string {
  const t = useTranslations('seating.guest');
  return (guest) =>
    [
      guest.ageGroup === 'adult' ? null : t(`age.${guest.ageGroup}`),
      guest.isPlusOne ? t('plusOne') : null,
      guest.rsvp === 'declined' ? t('declined') : null,
    ]
      .filter(Boolean)
      .join(' · ');
}

/** A guest who can be picked up: dragged with a mouse, or tapped and then placed. */
export function CarryRow({
  guest,
  detail,
  trailing,
}: {
  guest: SeatingGuestDto;
  detail?: ReactNode;
  trailing?: ReactNode;
}) {
  const t = useTranslations('seating.guest');
  const { engine, actions, ui, canSeat } = useEditor();
  const carried = useUi((s) => s.carry?.guestIds.includes(guest.id) ?? false);
  const meta = useGuestMeta()(guest);
  const name = fullName(guest);
  const toggle = () => {
    const seen = seatsNow(engine.state, [guest.id]);
    ui.setState({ carry: carried ? null : { guestIds: [guest.id], seen }, seat: null });
  };
  // WebKit reports a tap's click as a mouse, so how the press began is kept from the press.
  const pressedBy = useRef('');
  const down = (event: PointerEvent) => {
    pressedBy.current = event.pointerType;
    if (event.button !== 0 || event.pointerType === 'touch') return;
    event.preventDefault();
    actions.dragGuests({ guestIds: [guest.id], label: name }, event, toggle);
  };
  const Icon: LucideIcon = carried ? Check : Armchair;
  const text = (
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-1.5">
        {/* The button is named by what is written on it, after what it does. */}
        {canSeat ? <span className="sr-only">{t('pickUp')}</span> : null}
        <span className="min-w-0 break-words">{name}</span>
        {guest.rsvp === 'pending' ? (
          <span title={t('pending')} className="shrink-0 text-warn">
            <Clock size={12} aria-hidden="true" />
            <span className="sr-only">{t('pending')}</span>
          </span>
        ) : null}
      </span>
      {detail || meta ? (
        <span className="block truncate text-caption text-text-muted">{detail ?? meta}</span>
      ) : null}
    </span>
  );
  return (
    <li className="flex items-center gap-1">
      {canSeat ? (
        <button
          type="button"
          aria-pressed={carried}
          onPointerDown={down}
          // A mouse press is handled on release by the drag; keyboard and touch click here.
          onClick={(event) => {
            if (event.detail === 0 || pressedBy.current === 'touch') toggle();
          }}
          className={cx(
            'group flex min-h-10 min-w-0 flex-1 cursor-grab items-center gap-2 rounded-m px-2 py-1 text-left select-none max-md:min-h-11',
            carried ? 'bg-accent-soft' : 'hover:bg-surface-sunken',
          )}
        >
          {text}
          <Icon
            size={16}
            aria-hidden="true"
            className={cx(
              'shrink-0',
              carried ? 'text-accent' : 'text-text-muted opacity-60 group-hover:opacity-100',
            )}
          />
        </button>
      ) : (
        <span className="flex min-h-10 min-w-0 flex-1 items-center px-2">{text}</span>
      )}
      {trailing}
    </li>
  );
}
