'use client';

import { Users, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { ElementDto } from '@wp/core/contracts/floor';
import { isTableType, type ElementType, type Point } from '@wp/core/floor';
import type { SeatRef } from '@wp/core/seating';
import { useSalesNotice } from '@/components/billing/sales-notice';
import { usePlanAction } from '@/components/billing/plan-link';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { IconButton } from '@/components/ui/icon-button';
import { Sheet } from '@/components/ui/sheet';
import { useToast, useToastsAtTop } from '@/components/ui/toast';
import { useMediaQuery } from '@/components/ui/use-media-query';
import { ApiError } from '@/lib/api/error';
import {
  addElement,
  completeElement,
  copyElements,
  nudge,
  removeElements,
  tableRoom,
  toggleLock,
} from '@/lib/floor/element-actions';
import type { FloorEngine, Notice } from '@/lib/floor/engine';
import { classify } from '@/lib/floor/failure';
import type { QuickStart } from '@/lib/floor/quick-start';
import { fullName } from '@/lib/floor/scene';
import { placeGuests, seatsNow, unseat, type Target } from '@/lib/floor/seating-actions';
import { createUiStore, type Tool, type UiStore } from '@/lib/floor/ui-store';
import { REFERENCE_SCALE, type View } from '@/lib/floor/view';
import { useErrorText } from '@/lib/query/use-error-text';
import type { CanvasHandle, FloorCanvasProps } from './canvas/floor-canvas';
import type { SeatHit } from './canvas/gestures';
import { ContextBar } from './context-bar';
import { EditorContext, useElementName, type EditorActions } from './context';
import { CarryBanner, GuestPanel } from './guest-panel';
import { LinkBanner } from './link-banner';
import { Legend, PreviewBar, ProposalBar, SeatTooltip, ZoomControls } from './overlays';
import { requestCanvasFonts } from './canvas/fonts';
import { PlanPreview } from './canvas/plan-preview';
import { QuickStartCard } from './quick-start';
import { SeatChooser, useSeatTitle } from './seat-chooser';
import { ShortcutsDialog } from './shortcuts';
import { TableList } from './table-list';
import { SaveStatus, TopBar, useSeatedSummary, type EventChoice } from './top-bar';
import { VersionsDialog } from './versions';

// Rendered on the server as an empty box, so that the page itself asks for the chunk at once
// instead of after the editor has run.
const FloorCanvas = dynamic(() => import('./canvas/floor-canvas'));

requestCanvasFonts();

const POLL_MS = 3000;
const TOOL_KEYS: Record<string, Tool> = {
  KeyV: 'select',
  KeyH: 'hand',
  KeyO: 'round',
  KeyR: 'rect',
  KeyB: 'banquet',
  KeyT: 'label',
};
const BUILD_TOOLS = new Set<string>(['round', 'rect', 'banquet', 'label']);
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export interface EditorProps {
  engine: FloorEngine;
  title: string;
  backHref: string;
  events: readonly EventChoice[];
  eventId: string;
  onEventChange: (id: string) => void;
  /** Cache key of the saved versions of this plan. */
  versionsKey: readonly string[];
  /** Replaces the texts that speak of seating, for a plan that has no guests. */
  hints?: { phone: string; canvas: string };
}

/** Makes the cabinet behind the full-screen editor unreachable while it is open. */
function useCoverPage(root: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const covered: Element[] = [];
    let node: Element | null = root.current;
    // Up to the shell: the banner, the phone header, the sidebar and the tab bar.
    for (let level = 0; level < 3 && node?.parentElement; level += 1) {
      for (const sibling of node.parentElement.children) {
        if (sibling !== node && !sibling.hasAttribute('inert')) {
          sibling.setAttribute('inert', '');
          covered.push(sibling);
        }
      }
      node = node.parentElement;
    }
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      for (const element of covered) element.removeAttribute('inert');
      document.body.style.overflow = overflow;
    };
  }, [root]);
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]') !== null ||
    target.closest('[role="menu"], [role="listbox"]') !== null);

/** Forgets a selection or a chair that no longer exists. */
function ForgetMissing({ engine, ui }: { engine: FloorEngine; ui: UiStore }) {
  // On its own, so that selecting something does not render the whole editor again.
  const elements = useStore(engine.store, (s) => s.elements);
  const selection = useStore(ui, (s) => s.selection);
  const seat = useStore(ui, (s) => s.seat);
  useEffect(() => {
    const present = selection.filter((id) => elements[id]);
    if (present.length !== selection.length) ui.setState({ selection: present });
    if (seat) {
      const element = elements[seat.elementId];
      if (!element || seat.seatIndex >= element.seatCount) ui.setState({ seat: null });
    }
  }, [elements, selection, seat, ui]);
  return null;
}

/** The server's drawing of the plan, taken away once the canvas has its own. */
function UntilPainted({ painted, children }: { painted: StoreApi<boolean>; children: ReactNode }) {
  return useStore(painted) ? null : children;
}

/** A ticked box takes no text, so undo belongs to the plan there. */
const ticking = (target: EventTarget | null) =>
  target instanceof HTMLInputElement &&
  (target.type === 'checkbox' || target.type === 'radio') &&
  target.closest('[role="dialog"]') === null;

export function Editor(props: EditorProps) {
  const { engine } = props;
  const t = useTranslations('seating');
  const locale = useLocale();
  const toast = useToast();
  const errorText = useErrorText();
  const [ui] = useState(createUiStore);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<CanvasHandle>(null);
  const ghost = useRef<HTMLDivElement>(null);
  // Copies of what was copied, so that it can be pasted after the originals are gone.
  const clipboard = useRef<{ sources: ElementDto[]; pastes: number }>({ sources: [], pastes: 0 });
  const router = useRouter();
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const phone = useMediaQuery('(max-width: 599px), (pointer: coarse) and (max-height: 599px)');
  const compact = useMediaQuery('(max-width: 899px)');
  const elementName = useElementName();

  const state = useStore(engine.store);
  const list = useStore(ui, (s) => s.list);
  const carry = useStore(ui, (s) => s.carry);
  const proposal = useStore(ui, (s) => s.proposal);
  const preview = useStore(ui, (s) => s.preview);
  const guestsOpen = useStore(ui, (s) => s.guestsOpen);
  const tool = useStore(ui, (s) => s.tool);

  // Stores, so that the first view and the first paint do not render the whole editor again.
  const [zoom] = useState(() => createStore(() => REFERENCE_SCALE));
  const [painted] = useState(() => createStore(() => false));
  const [hover, setHover] = useState<{ x: number; y: number; name: string } | null>(null);
  const [help, setHelp] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [autoseatBusy, setAutoseatBusy] = useState(false);
  const [blank, setBlank] = useState(false);
  const [phoneHint, setPhoneHint] = useState(true);
  const [announcement, setAnnouncement] = useState('');
  const [creating, setCreating] = useState(false);

  const looking = preview !== null || proposal !== null;
  const canBuild = state.canWrite && !phone && !looking;
  const canSeat = state.canWrite && !looking && Boolean(engine.adapter.seating);
  const hasElements = Object.keys(state.elements).length > 0;
  const hasPlan = hasElements || blank || !canBuild;
  const onPainted = useCallback(() => painted.setState(true, true), [painted]);
  const taken = useMemo(
    () =>
      new Set(
        Object.values(state.assignments).flatMap(({ seat }) =>
          seat ? [`${seat.elementId}:${seat.seatIndex}`] : [],
        ),
      ),
    [state.assignments],
  );

  useCoverPage(root);
  // Their own buttons are at the bottom of the plan, where a toast would cover them.
  useToastsAtTop(looking);

  const announce = useCallback((message: string) => {
    // A changed string is announced again even when the words repeat.
    setAnnouncement((previous) => (previous === message ? `${message} ` : message));
  }, []);

  /** Cancels a departure that waits for the connection. */
  const stayPut = useRef(() => {});
  useEffect(() => () => stayPut.current(), []);

  /** Goes elsewhere once everything is saved. */
  const leave = useCallback(
    async (go: () => void) => {
      stayPut.current();
      if (engine.state.pending === 0) {
        // Without a connection the browser would show its own error page instead of ours.
        if (!navigator.onLine) toast({ id: 'leaving', message: t('leaving.offline') });
        else go();
        return;
      }
      if (engine.state.link === 'ok') toast({ id: 'leaving', message: t('leaving.saving') });
      if (await engine.whenSaved()) go();
      else setLeaving(() => go);
    },
    [engine, t, toast],
  );

  /** Without a connection no other page opens, so the move waits until the queue is empty. */
  const leaveLater = useCallback(
    (go: () => void) => {
      const edits = engine.edits;
      let cancelled = false;
      stayPut.current = () => {
        cancelled = true;
      };
      toast({ id: 'leaving', message: t('leaving.later') });
      void engine.settled().then(() => {
        if (!cancelled && engine.edits === edits && !engine.state.failed) go();
      });
    },
    [engine, t, toast],
  );

  const upgrade = usePlanAction('seating');
  const salesNotice = useSalesNotice(true);
  const limitReached = useCallback(
    () =>
      toast({
        id: 'table-limit',
        tone: salesNotice ? undefined : 'error',
        message: [t('limit.tables', { count: engine.state.limits.maxTables ?? 0 }), salesNotice]
          .filter(Boolean)
          .join(' '),
        action: upgrade,
      }),
    [engine, t, toast, upgrade, salesNotice],
  );

  const actions = useMemo<EditorActions>(() => {
    const seatGuests = (
      guestIds: readonly string[],
      target: Target,
      seen?: Record<string, SeatRef | null>,
    ) => {
      const result = placeGuests(engine, guestIds, target, seen);
      const element = engine.state.elements[target.elementId];
      if (!result.ok) {
        const message =
          result.reason === 'no_room'
            ? t('notice.noRoom', { free: result.free, needed: result.needed })
            : result.reason === 'locked_table'
              ? t('limit.readOnlyTable')
              : t('notice.cannotSeat');
        toast({ id: 'seat', tone: 'error', message });
        return false;
      }
      if (result.seated === 0 || result.intent === null) return true;
      const first = engine.state.guests[guestIds[0]!];
      if (element && first) {
        announce(
          t('notice.seated', {
            count: guestIds.length,
            name: fullName(first),
            table: elementName(element),
          }),
        );
      }
      const [displaced] = result.displaced;
      const other = displaced ? engine.state.guests[displaced] : undefined;
      if (other) {
        toast({
          id: 'seat',
          message: t('notice.displaced', { name: fullName(other) }),
          action: { label: t('toolbar.undo'), onClick: () => engine.undo(result.intent!) },
        });
      }
      return true;
    };
    const unseatGuests = (guestIds: readonly string[], seen?: Record<string, SeatRef | null>) => {
      unseat(engine, guestIds, seen);
      const first = engine.state.guests[guestIds[0]!];
      if (first) announce(t('notice.unseated', { name: fullName(first) }));
    };
    const refuseDrop = () => toast({ id: 'seat', tone: 'error', message: t('notice.dropNowhere') });
    return {
      seat: seatGuests,
      unseat: unseatGuests,
      announce,
      show: (elementId) => {
        ui.setState({ list: false, selection: [elementId] });
        canvas.current?.reveal(elementId);
      },
      dragGuests: (dragged, event, onTap) => {
        const from = { x: event.clientX, y: event.clientY };
        const seen = seatsNow(engine.state, dragged.guestIds);
        let moved = false;
        const end = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', end);
          window.removeEventListener('keydown', escape, true);
          if (ghost.current) ghost.current.hidden = true;
          canvas.current?.markDrop(null);
        };
        const move = (e: PointerEvent) => {
          if (e.pointerId !== event.pointerId) return;
          if (!moved && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 5) return;
          const element = ghost.current;
          if (!moved && element) {
            element.textContent =
              dragged.guestIds.length > 1
                ? `${dragged.label} +${dragged.guestIds.length - 1}`
                : dragged.label;
            element.hidden = false;
          }
          moved = true;
          if (element) element.style.translate = `${e.clientX + 12}px ${e.clientY + 8}px`;
          canvas.current?.markDrop(canvas.current.targetAt(e.clientX, e.clientY));
        };
        const up = (e: PointerEvent) => {
          if (e.pointerId !== event.pointerId) return;
          end();
          if (!moved) return onTap?.();
          const target = canvas.current?.targetAt(e.clientX, e.clientY);
          const over = document.elementFromPoint(e.clientX, e.clientY);
          if (target) seatGuests(dragged.guestIds, target, seen);
          // Back on the guest list: a seated guest loses the chair, anyone else is put back.
          else if (over?.closest('aside, [data-drop="unseated"]')) {
            if (dragged.fromSeat) unseatGuests(dragged.guestIds, seen);
          } else refuseDrop();
          ui.setState({ carry: null });
        };
        const escape = (e: KeyboardEvent) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          end();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', end);
        window.addEventListener('keydown', escape, true);
      },
    };
  }, [engine, ui, t, toast, announce, elementName]);

  // Follow the co-editor while the page is looked at.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void engine.poll();
    };
    const timer = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('online', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('online', tick);
    };
  }, [engine]);

  /** The delete that the toast offers to undo. */
  const removal = useRef<number | null>(null);
  const onNotice = useRef<(notice: Notice) => void>(() => {});
  useEffect(() => {
    onNotice.current = (notice) => {
      if (notice.kind === 'conflict') {
        const message = t('notice.conflict', { name: elementName(notice.element) });
        // A refused delete takes its own "Undo" off the screen.
        const refused = notice.intent !== undefined && notice.intent === removal.current;
        toast({ id: refused ? 'removed' : `conflict:${notice.element.id}`, message });
      } else if (notice.kind === 'replay_conflict') {
        const message = notice.partial ? t('notice.replayPartial') : t('notice.replayConflict');
        toast({ id: 'replay-conflict', message });
      } else if (notice.kind === 'seats_conflict') {
        toast({ id: 'seats-conflict', message: t('notice.seatsConflict') });
      } else if (notice.kind === 'plan_conflict') {
        toast({ id: 'plan-conflict', message: t('notice.planConflict') });
      } else if (notice.kind === 'rules_conflict') {
        toast({ id: 'rules-conflict', message: t('notice.rulesConflict') });
      } else if (notice.kind === 'error') {
        const { error } = notice;
        if (error instanceof ApiError && error.code === 'plan_limit_reached') return limitReached();
        const failure = classify(error);
        // The general sentences for these speak of form fields, and there are none here.
        const rejected =
          error instanceof ApiError &&
          (error.code === 'validation_failed' || error.code === 'bad_request');
        const message =
          failure.kind === 'no_access' && !failure.readOnly
            ? t('notice.noAccess')
            : rejected
              ? t('notice.rejected')
              : t('notice.dropped', { reason: errorText(error) });
        toast({ id: 'save-error', tone: 'error', message });
      }
    };
  });
  useEffect(() => {
    const stop = engine.subscribeNotices((notice) => onNotice.current(notice));
    // A change refused after the editor was left still has to be told.
    return () => void engine.settled().then(stop);
  }, [engine]);

  // Picking a guest up closes the sheet, and seating them does not bring it back.
  useEffect(
    () =>
      ui.subscribe((now, before) => {
        if (now.carry && !before.carry && now.guestsOpen) ui.setState({ guestsOpen: false });
      }),
    [ui],
  );

  // A control that goes away with what it acted on must not drop the keyboard to the page.
  useEffect(
    () =>
      ui.subscribe((now, before) => {
        const closed =
          (before.proposal && !now.proposal) || (before.preview && !now.preview) || false;
        if (!closed && now.selection.length >= before.selection.length) return;
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) canvas.current?.focus();
        });
      }),
    [ui],
  );

  const copy = useCallback(
    (sources: readonly ElementDto[], offset?: number) => {
      const copies = copyElements(engine, sources, offset);
      if (copies === null) limitReached();
      else if (copies.length > 0) ui.setState({ selection: copies });
    },
    [engine, ui, limitReached],
  );
  const duplicate = useCallback(
    (ids: readonly string[]) => copy(ids.flatMap((id) => engine.state.elements[id] ?? [])),
    [engine, copy],
  );
  const remove = useCallback(
    (ids: readonly string[]) => {
      const { count, intent } = removeElements(engine, ids);
      if (intent === null) return;
      removal.current = intent;
      ui.setState({ selection: [] });
      toast({
        id: 'removed',
        message: t('notice.removed', { count }),
        action: { label: t('toolbar.undo'), onClick: () => engine.undo(intent) },
      });
    },
    [engine, ui, t, toast],
  );

  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keys.current = (event) => {
      const shortcut = event.metaKey || event.ctrlKey;
      if (event.defaultPrevented) return;
      if (typing(event.target) && !(shortcut && ticking(event.target))) return;
      // Nothing is edited from the keyboard while the pointer holds something.
      if (canvas.current?.busy() && event.code !== 'Escape') return;
      const { selection: chosen, snap, grid } = ui.getState();
      const build = canBuild && !list;
      const done = () => event.preventDefault();
      if (shortcut) {
        if (event.code === 'KeyZ' && state.canWrite && !looking) {
          done();
          if (event.shiftKey) engine.redo();
          else engine.undo();
        } else if (event.code === 'KeyY' && state.canWrite && !looking) {
          done();
          engine.redo();
        } else if (!build) return;
        else if (event.code === 'KeyD') {
          done();
          duplicate(chosen);
        } else if (event.code === 'KeyC') {
          const sources = chosen.flatMap((id) => engine.state.elements[id] ?? []);
          if (sources.length > 0) clipboard.current = { sources, pastes: 0 };
        } else if (event.code === 'KeyV') {
          done();
          clipboard.current.pastes += 1;
          copy(clipboard.current.sources, 40 * clipboard.current.pastes);
        } else if (event.code === 'KeyA') {
          done();
          ui.setState({ selection: Object.keys(engine.state.elements) });
        } else if (event.code === 'KeyL') {
          done();
          toggleLock(engine, chosen);
        }
        return;
      }
      if (event.altKey) return;
      const tool = TOOL_KEYS[event.code];
      const onCanvas =
        event.target instanceof HTMLElement &&
        (event.target === document.body || event.target.closest('[data-testid="floor-canvas"]'));
      if (event.code === 'Space' && onCanvas) {
        done();
        canvas.current?.pan(true);
      } else if (event.key === '?') setHelp(true);
      else if (event.code === 'Escape') {
        if (canvas.current?.abort()) return;
        const current = ui.getState();
        if (current.carry) ui.setState({ carry: null });
        else if (current.seat) ui.setState({ seat: null });
        else if (current.tool !== 'select') ui.setState({ tool: 'select' });
        else if (current.proposal) ui.setState({ proposal: null });
        else if (current.preview) ui.setState({ preview: null });
        else ui.setState({ selection: [] });
      } else if (tool && (build || !BUILD_TOOLS.has(tool))) ui.setState({ tool });
      else if (event.code === 'KeyS') ui.setState({ snap: !snap });
      else if (event.code === 'KeyG') ui.setState({ grid: !grid });
      else if (event.key === '+' || event.key === '=') canvas.current?.zoomBy(1.25);
      else if (event.key === '-') canvas.current?.zoomBy(0.8);
      else if (event.key === '0') canvas.current?.fit();
      else if (event.key === '1') canvas.current?.zoomTo(REFERENCE_SCALE);
      else if ((event.key === 'Delete' || event.key === 'Backspace') && build && chosen.length) {
        done();
        remove(chosen);
      } else if (ARROWS[event.key] && build && chosen.length && onCanvas) {
        done();
        const step = event.shiftKey ? engine.state.plan.gridCm : 1;
        const [dx, dy] = ARROWS[event.key]!;
        nudge(engine, chosen, dx * step, dy * step);
      }
    };
  });
  useEffect(() => {
    const down = (event: KeyboardEvent) => keys.current(event);
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space') canvas.current?.pan(false);
    };
    const away = () => canvas.current?.pan(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', away);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', away);
    };
  }, []);

  const captions = useMemo(
    () => ({
      stage: t('types.stage'),
      dance_floor: t('types.dance_floor'),
      bar: t('types.bar'),
      label: t('types.label'),
    }),
    [t],
  );
  const labels = useMemo<FloorCanvasProps['labels']>(() => {
    const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    const cm = t('units.cm');
    const meters = t('units.m');
    return {
      size: (e) =>
        e.type === 'round' || e.type === 'column'
          ? `Ø ${number.format(e.w)} ${cm}`
          : `${number.format(e.w)} × ${number.format(e.h)} ${cm}`,
      distance: (value) =>
        value >= 100 ? `${number.format(value / 100)} ${meters}` : `${number.format(value)} ${cm}`,
      problem: (kind) => t(`marks.${kind}`),
    };
  }, [locale, t]);

  const onHover = useCallback(
    (hit: SeatHit | null) => {
      const at = hit && canvas.current?.seatOnScreen(hit);
      if (!hit || !at) return setHover(null);
      const guest = hit.guestId ? engine.state.guests[hit.guestId] : undefined;
      const number = hit.seatIndex + 1;
      const name = guest ? fullName(guest) : t('freeSeatN', { seat: number });
      setHover((previous) =>
        previous && previous.x === at.x && previous.y === at.y && previous.name === name
          ? previous
          : { ...at, name },
      );
    },
    [engine, t],
  );
  const onViewChange = useCallback(
    (view: View) => {
      zoom.setState(view.scale, true);
      setHover(null);
    },
    [zoom],
  );
  const onChooseSeat = useCallback(
    (chosen: SeatRef) => {
      const current = ui.getState();
      setHover(null);
      if (current.carry) {
        const { guestIds, seen } = current.carry;
        if (actions.seat(guestIds, chosen, seen)) ui.setState({ carry: null });
        return;
      }
      ui.setState({ seat: chosen, selection: [], guestsOpen: false });
      // Keep the chair above the sheet that is about to cover the lower half.
      if (compact) canvas.current?.reveal(chosen.elementId, window.innerHeight * 0.5);
    },
    [ui, actions, compact],
  );
  const onTapTable = useCallback(
    (elementId: string) => {
      const current = ui.getState();
      if (!current.carry) {
        if (phone) canvas.current?.approach(elementId);
        return;
      }
      const { guestIds, seen } = current.carry;
      if (actions.seat(guestIds, { elementId }, seen)) ui.setState({ carry: null });
    },
    [ui, actions, phone],
  );
  const onRefusedDrop = useCallback(
    () => toast({ id: 'seat', tone: 'error', message: t('notice.dropNowhere') }),
    [t, toast],
  );
  const onPlace = useCallback(
    (type: ElementType, at: Point) => {
      const id = addElement(engine, type, at);
      if (id === null) limitReached();
      else ui.setState({ selection: [id] });
      ui.setState({ tool: 'select' });
    },
    [engine, ui, limitReached],
  );
  const onDragGuest = useCallback(
    (hit: SeatHit, event: PointerEvent) => {
      const guest = hit.guestId ? engine.state.guests[hit.guestId] : undefined;
      if (!guest) return;
      setHover(null);
      actions.dragGuests({ guestIds: [guest.id], label: fullName(guest), fromSeat: true }, event);
    },
    [engine, actions],
  );

  /** Both need everything saved, and waiting for a server that is away would look frozen. */
  const savedFirst = async () => {
    if (engine.state.link === 'ok' && (await engine.whenSaved())) return true;
    const message =
      engine.state.link === 'offline'
        ? errorText(new ApiError('network', 0))
        : t('leaving.unsaved');
    toast({ tone: 'error', message });
    return false;
  };

  const autoseat = async () => {
    if (!engine.state.limits.autoseat) {
      toast({
        id: 'upsell',
        message: [t('autoseat.upsell'), salesNotice].filter(Boolean).join(' '),
        action: upgrade,
      });
      return;
    }
    setAutoseatBusy(true);
    try {
      if (!(await savedFirst())) return;
      const result = await engine.adapter.seating!.autoseat(false);
      ui.setState({ proposal: result, selection: [], seat: null, carry: null, list: false });
    } catch (error) {
      toast({ tone: 'error', message: errorText(error) });
    } finally {
      setAutoseatBusy(false);
    }
  };

  const restore = async () => {
    const version = ui.getState().preview;
    if (!version) return;
    try {
      if (!(await savedFirst())) return;
      await engine.adapter.versions!.restore(version.id);
      ui.setState({ preview: null });
      await engine.reload();
      engine.forgetHistory();
      toast({ message: t('versions.restored') });
    } catch (error) {
      if (salesNotice && error instanceof ApiError && error.code === 'plan_limit_reached') {
        return limitReached();
      }
      toast({ tone: 'error', message: errorText(error) });
    }
  };

  const create = async (result: QuickStart, seen: { widthCm: number; heightCm: number }) => {
    setCreating(true);
    try {
      addAll(engine, result, seen);
      setBlank(true);
      requestAnimationFrame(() => canvas.current?.fit());
    } finally {
      setCreating(false);
    }
  };

  const room = tableRoom(state);
  const context = { engine, ui, actions, canvas, phone, compact, canBuild, canSeat };

  return (
    <EditorContext.Provider value={context}>
      <div
        ref={root}
        data-testid="seating-editor"
        className="fixed inset-0 z-35 flex flex-col bg-bg"
      >
        <TopBar
          backHref={props.backHref}
          onBack={() => void leave(() => router.push(props.backHref))}
          title={props.title}
          events={props.events}
          eventId={props.eventId}
          onEventChange={(id) => void leave(() => props.onEventChange(id))}
          onVersions={engine.adapter.versions ? () => setVersionsOpen(true) : undefined}
          onAutoseat={canSeat && engine.adapter.seating ? () => void autoseat() : undefined}
          autoseatBusy={autoseatBusy}
          onHelp={() => setHelp(true)}
          hasPlan={hasPlan}
        />
        {!phone && hasPlan && !list ? (
          <ContextBar
            onDuplicate={() => duplicate(ui.getState().selection)}
            onDelete={() => remove(ui.getState().selection)}
          />
        ) : null}

        <LinkBanner link={state.link} />
        {!state.canWrite && state.link !== 'no_access' ? (
          <p className="bg-surface-group px-4 py-2 text-small text-text-secondary">
            {t('readOnly')}
          </p>
        ) : null}
        {phone && state.canWrite && phoneHint ? (
          <p className="flex items-center gap-2 bg-surface-group py-1 pr-1 pl-4 text-caption text-text-secondary">
            <span className="min-w-0 flex-1">{props.hints?.phone ?? t('phoneHint')}</span>
            <IconButton
              icon={X}
              label={t('hideHint')}
              size="sm"
              onClick={() => setPhoneHint(false)}
            />
          </p>
        ) : null}

        <div className="flex min-h-0 flex-1">
          {!compact && hasPlan && engine.adapter.seating ? (
            <aside
              aria-label={t('panel.label')}
              className="flex w-66 shrink-0 flex-col border-r border-line bg-surface"
            >
              <GuestPanel />
            </aside>
          ) : null}

          {/* The paper around the hall never moves, so the page paints it, not the canvas. */}
          <div className="relative min-w-0 flex-1 overflow-hidden bg-canvas bg-[radial-gradient(circle_at_1.5px_1.5px,var(--color-canvas-dot)_1px,transparent_1.5px)] bg-[length:16px_16px]">
            {list ? (
              <TableList />
            ) : (
              <>
                <FloorCanvas
                  ref={canvas}
                  engine={engine}
                  ui={ui}
                  label={t('canvasLabel')}
                  describedBy="floor-help"
                  captions={captions}
                  labels={labels}
                  phone={phone}
                  canBuild={() => canBuild}
                  canSeat={() => canSeat}
                  onViewChange={onViewChange}
                  onHover={onHover}
                  onChooseSeat={onChooseSeat}
                  onTapTable={onTapTable}
                  onRefusedDrop={onRefusedDrop}
                  onPlace={onPlace}
                  onDragGuest={onDragGuest}
                  onPainted={onPainted}
                />
                <UntilPainted painted={painted}>
                  <PlanPreview plan={state.plan} elements={state.elements} taken={taken} />
                </UntilPainted>
                <p id="floor-help" className="sr-only">
                  {props.hints?.canvas ?? t('canvasHelp')}
                </p>
                {hasPlan ? <Legend /> : null}
                {hasPlan && !looking && !phone ? <ZoomControls zoom={zoom} /> : null}
                <ProposalBar />
                <PreviewBar onRestore={() => void restore()} />
                {hasPlan && !hasElements && canBuild ? (
                  <p className="pointer-events-none absolute inset-x-4 top-4 mx-auto w-fit rounded-m bg-surface px-3 py-2 text-small text-text-secondary shadow-lift">
                    {t('empty.hint')}
                  </p>
                ) : null}
              </>
            )}
            {!hasPlan ? (
              <div className="absolute inset-0 flex items-start justify-center overflow-y-auto p-4 md:items-center">
                <QuickStartCard
                  guests={Object.values(state.guests).filter((g) => g.rsvp !== 'declined').length}
                  maxTables={Number.isFinite(room) ? room : null}
                  hall={state.plan}
                  busy={creating}
                  onCreate={(result, seen) => void create(result, seen)}
                  onEmpty={() => setBlank(true)}
                />
              </div>
            ) : null}
          </div>
        </div>

        {compact && hasPlan && engine.adapter.seating && !preview && !proposal ? (
          <PhoneBar />
        ) : null}

        {compact ? (
          <>
            <Sheet
              title={t('panel.label')}
              open={guestsOpen && !carry}
              onOpenChange={(open) => ui.setState({ guestsOpen: open })}
              height="full"
            >
              <div className="-mx-4 flex h-full flex-col">
                <GuestPanel header={false} />
              </div>
            </Sheet>
            <SeatSheet />
          </>
        ) : null}

        {versionsOpen && engine.adapter.versions ? (
          <VersionsDialog
            open={versionsOpen}
            onOpenChange={setVersionsOpen}
            queryKey={props.versionsKey}
          />
        ) : null}
        <ShortcutsDialog open={help} onOpenChange={setHelp} />
        <ConfirmDialog
          open={leaving !== null}
          onOpenChange={(open) => !open && setLeaving(null)}
          title={t('leaving.title')}
          description={t('leaving.body')}
          confirmLabel={t('leaving.go')}
          cancelLabel={t('leaving.stay')}
          tone="primary"
          onConfirm={() => {
            if (leaving) leaveLater(leaving);
          }}
        />
        <ForgetMissing engine={engine} ui={ui} />
        {hover && !carry ? <SeatTooltip at={hover} name={hover.name} /> : null}
        <div
          ref={ghost}
          hidden
          aria-hidden="true"
          className="pointer-events-none fixed top-0 left-0 z-60 rounded-full bg-text px-3 py-1 text-small whitespace-nowrap text-text-on-ink shadow-lift"
        />
        <p className="sr-only" aria-live="polite">
          {announcement}
        </p>
        <span className="sr-only md:hidden">
          <SaveStatus />
        </span>
        <span className="sr-only" data-testid="tool">
          {tool}
        </span>
      </div>
    </EditorContext.Provider>
  );
}

/** A quick start, the hall and everything in it, is one undo step. */
function addAll(
  engine: FloorEngine,
  result: QuickStart,
  seen: { widthCm: number; heightCm: number },
) {
  const before = Object.values(engine.state.elements);
  const zStart = Math.max(0, ...before.map((e) => e.zIndex)) + 1;
  const elements = result.elements.map((body, i) =>
    completeElement(body, isTableType(body.type) ? zStart + i : 0),
  );
  engine.change(
    (doc) => {
      Object.assign(doc.hall, { widthCm: result.widthCm, heightCm: result.heightCm });
      for (const element of elements) doc.elements[element.id] = element;
    },
    { seen: (doc) => void Object.assign(doc.hall, seen) },
  );
}

/** The bar under the plan on narrow screens. */
function PhoneBar() {
  const t = useTranslations('seating.panel');
  const context = useContext(EditorContext)!;
  const carry = useStore(context.ui, (s) => s.carry);
  const { unseated } = useSeatedSummary();
  return (
    <div className="border-t border-line-strong bg-surface p-2 pb-[max(8px,env(safe-area-inset-bottom))]">
      {carry ? (
        <CarryBanner />
      ) : (
        <Button
          block
          size="lg"
          icon={Users}
          onClick={() => context.ui.setState({ guestsOpen: true, seat: null })}
        >
          {unseated > 0 ? t('openGuestsCount', { count: unseated }) : t('openGuests')}
        </Button>
      )}
    </div>
  );
}

/** The chooser for one chair, under a plan that stays visible and usable. */
function SeatSheet() {
  const context = useContext(EditorContext)!;
  const seat = useStore(context.ui, (s) => s.seat);
  const list = useStore(context.ui, (s) => s.list);
  const title = useSeatTitle(seat);
  return (
    <Sheet
      title={title}
      open={seat !== null && !list}
      onOpenChange={(open) => !open && context.ui.setState({ seat: null })}
      height="half"
      modal={false}
    >
      {seat ? (
        <SeatChooser
          key={`${seat.elementId}:${seat.seatIndex}`}
          seat={seat}
          onDone={() => context.ui.setState({ seat: null })}
          onMove={(next) => context.ui.setState({ seat: next })}
        />
      ) : null}
    </Sheet>
  );
}
