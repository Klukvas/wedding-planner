'use client';

import type { ElementDto, PlanDto, VersionPreviewDto } from '@wp/core/contracts/floor';
import type { RuleDto, SeatAssignmentDto } from '@wp/core/contracts/seating';
import { seatsOf, type Box, type ElementType, type Point } from '@wp/core/floor';
import type { SeatRef } from '@wp/core/seating';
import type { Context } from 'konva/lib/Context';
import type { Layer as KonvaLayer } from 'konva/lib/Layer';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Layer, Shape, Stage } from 'react-konva';
import { guestAt, type Target } from '@/lib/floor/seating-actions';
import type { EngineState, FloorEngine } from '@/lib/floor/engine';
import { Painter, type Labels } from '@/lib/floor/painter';
import { drawOrder, occupancyOf, problemsOf, violationsOf, contentBox } from '@/lib/floor/scene';
import { SpriteCache } from '@/lib/floor/sprites';
import { loadCanvasFonts, readTheme } from '@/lib/floor/theme';
import { resetTextMeasure } from '@/lib/floor/draw';
import type { UiState, UiStore } from '@/lib/floor/ui-store';
import {
  fitBox,
  REFERENCE_SCALE,
  toPlanPoint,
  toScreenPoint,
  zoomAt,
  type View,
} from '@/lib/floor/view';
import { Gestures, type SeatHit } from './gestures';

export interface CanvasHandle {
  fit: () => void;
  zoomBy: (factor: number) => void;
  zoomTo: (scale: number) => void;
  /** Brings an element into view, clear of `bottom` pixels covered by a sheet. */
  reveal: (elementId: string, bottom?: number) => void;
  /** On a plan too small to hit a chair, moves close to one table. */
  approach: (elementId: string) => void;
  /** Plan point in the middle of what is visible. */
  center: () => Point;
  targetAt: (clientX: number, clientY: number) => Target | null;
  markDrop: (target: Target | null) => void;
  seatOnScreen: (seat: SeatRef) => Point | null;
  abort: () => boolean;
}

export interface FloorCanvasProps {
  ref?: Ref<CanvasHandle>;
  engine: FloorEngine;
  ui: UiStore;
  label: string;
  describedBy?: string;
  captions: Partial<Record<ElementType, string>>;
  labels: Labels;
  phone: boolean;
  canBuild: () => boolean;
  canSeat: () => boolean;
  onViewChange: (view: View) => void;
  onHover: (hit: SeatHit | null) => void;
  onChooseSeat: (seat: SeatRef) => void;
  onTapTable: (elementId: string) => void;
  onPlace: (type: ElementType, at: Point) => void;
  onDragGuest: (hit: SeatHit, event: PointerEvent) => void;
  /** The plan is on the canvas for the first time. */
  onPainted?: () => void;
}

const indexById = <T extends { id: string }>(list: readonly T[]): Record<string, T> =>
  Object.fromEntries(list.map((item) => [item.id, item]));

/** What is on screen: the live plan, a proposal laid over it or a saved version. */
export function shownPlan(
  state: EngineState,
  proposal: UiState['proposal'],
  preview: VersionPreviewDto | null,
): {
  plan: PlanDto;
  elements: Record<string, ElementDto>;
  assignments: Record<string, SeatAssignmentDto>;
  rules: Record<string, RuleDto>;
  proposed: Set<string>;
} {
  if (preview) {
    return {
      plan: { ...state.plan, widthCm: preview.widthCm, heightCm: preview.heightCm },
      elements: indexById(preview.elements),
      assignments: Object.fromEntries(preview.assignments.map((a) => [a.guestId, a])),
      rules: indexById(preview.rules),
      proposed: new Set(),
    };
  }
  const { plan, elements, rules } = state;
  if (!proposal) {
    return { plan, elements, rules, assignments: state.assignments, proposed: new Set() };
  }
  const assignments = { ...state.assignments };
  for (const op of proposal.ops) {
    assignments[op.guestId] = { guestId: op.guestId, seat: op.to, displacedFrom: null };
  }
  return {
    plan,
    elements,
    rules,
    assignments,
    proposed: new Set(proposal.ops.flatMap((op) => (op.to ? [op.guestId] : []))),
  };
}

/** Height kept clear under a fitted plan for the legend and the zoom buttons. */
const CONTROLS_PX = 48;

const fitPlan = (box: Box, size: { width: number; height: number }) =>
  fitBox(box, { width: size.width, height: Math.max(1, size.height - CONTROLS_PX) }, 24);

export default function FloorCanvas(props: FloorCanvasProps) {
  const { engine, ui, ref } = props;
  const container = useRef<HTMLDivElement>(null);
  const base = useRef<KonvaLayer>(null);
  const top = useRef<KonvaLayer>(null);
  const painter = useRef<Painter | null>(null);
  const gestures = useRef<Gestures | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [ready, setReady] = useState(false);
  // Gesture handlers live as long as the canvas and must see the latest callbacks.
  const latest = useRef(props);
  const placed = useRef(false);
  // Konva keeps these; they reach the painter only when it draws.
  const [draw] = useState(() => ({
    base: (context: Context) => {
      const paint = painter.current;
      paint?.paintBase(context._context);
      const element = container.current;
      if (!element || element.dataset.painted || !paint?.scene || !placed.current) return;
      element.dataset.painted = 'true';
      latest.current.onPainted?.();
    },
    top: (context: Context) => painter.current?.paintTop(context._context),
  }));
  useEffect(() => {
    latest.current = props;
  });

  useEffect(() => {
    const element = container.current!;
    const theme = readTheme(element);
    const sprites = new SpriteCache(theme);
    const paint = new Painter(theme, sprites, {
      size: (e) => latest.current.labels.size(e),
      distance: (cm) => latest.current.labels.distance(cm),
    });
    painter.current = paint;

    const update = () => {
      const state = engine.state;
      const marks = ui.getState();
      const shown = shownPlan(state, marks.proposal, marks.preview);
      const violations = violationsOf(shown.rules, state.guests, shown.assignments);
      paint.scene = {
        plan: shown.plan,
        elements: drawOrder(shown.elements),
        occupancy: occupancyOf({
          guests: state.guests,
          assignments: shown.assignments,
          violations,
          proposed: shown.proposed,
        }),
        selection: new Set(marks.selection),
        violations,
        problems: problemsOf(shown.plan, shown.elements),
        captions: latest.current.captions,
        grid: marks.grid,
        editable: latest.current.canBuild(),
      };
      paint.marks.seat = marks.seat;
      base.current?.batchDraw();
      top.current?.batchDraw();
    };

    gestures.current = new Gestures(element, paint, engine, ui, {
      canBuild: () => latest.current.canBuild(),
      canSeat: () => latest.current.canSeat(),
      paintBase: () => base.current?.batchDraw(),
      paintTop: () => top.current?.batchDraw(),
      viewSettled: (view) => {
        // For browser tests: a canvas has no nodes to find a table by.
        element.dataset.view = `${view.scale},${view.x},${view.y}`;
        latest.current.onViewChange(view);
      },
      hover: (hit) => latest.current.onHover(hit),
      chooseSeat: (seat) => latest.current.onChooseSeat(seat),
      tapTable: (id) => latest.current.onTapTable(id),
      place: (type, at) => latest.current.onPlace(type, at),
      dragGuest: (hit, event) => latest.current.onDragGuest(hit, event),
      guestAt: (seat) => {
        const marks = ui.getState();
        if (marks.preview || marks.proposal) return null;
        return guestAt(engine.state, seat);
      },
    });

    const offEngine = engine.store.subscribe(update);
    const offUi = ui.subscribe(update);
    update();
    let alive = true;
    void loadCanvasFonts(theme).then(() => {
      if (!alive) return;
      resetTextMeasure();
      sprites.clear();
      setReady(true);
    });
    return () => {
      alive = false;
      offEngine();
      offUi();
      gestures.current?.destroy();
    };
  }, [engine, ui]);

  useEffect(() => {
    const element = container.current!;
    const observer = new ResizeObserver(() => {
      const box = element.getBoundingClientRect();
      setSize({ width: Math.round(box.width), height: Math.round(box.height) });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const initialView = (): View => {
    const state = engine.state;
    const box = contentBox(state.plan, state.elements);
    if (!latest.current.phone) return fitPlan(box, size);
    // A phone opens close enough to read names: two tables across, from the top left.
    const fitted = fitBox(box, size, 8);
    const scale = Math.max(fitted.scale, size.width / 590);
    const tables = drawOrder(state.elements).filter((e) => e.seatCount > 0);
    const first = tables.sort((a, b) => a.x + a.y - (b.x + b.y))[0];
    if (!first) return fitted;
    return { scale, x: size.width / 4 + 8 - first.x * scale, y: 130 - first.y * scale };
  };

  const previous = useRef(size);
  /** When "fit" was last asked for: panels that open right after it must not leave it behind. */
  const fitted = useRef(-Infinity);
  useEffect(() => {
    const paint = painter.current;
    if (!paint || !ready || size.width === 0 || size.height === 0) return;
    paint.size = size;
    paint.dpr = base.current?.getCanvas().getPixelRatio() ?? window.devicePixelRatio;
    const before = previous.current;
    previous.current = size;
    if (!placed.current) {
      placed.current = true;
      gestures.current!.setView(initialView());
    } else if (performance.now() - fitted.current < 600) {
      gestures.current!.setView(initialView());
    } else {
      const view = paint.view;
      gestures.current!.setView({
        ...view,
        x: view.x + (size.width - (before.width || size.width)) / 2,
        y: view.y + (size.height - (before.height || size.height)) / 2,
      });
    }
    // initialView only reads refs and the current size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, ready]);

  useImperativeHandle(ref, () => {
    const paint = () => painter.current!;
    const set = (view: View) => gestures.current?.setView(view);
    const middle = () => ({ x: paint().size.width / 2, y: paint().size.height / 2 });
    return {
      fit: () => {
        fitted.current = performance.now();
        const scene = paint().scene;
        if (!scene) return;
        const box = contentBox(scene.plan, indexById(scene.elements));
        set(latest.current.phone ? fitBox(box, paint().size, 8) : fitPlan(box, paint().size));
      },
      zoomBy: (factor) => set(zoomAt(paint().view, middle(), paint().view.scale * factor)),
      zoomTo: (scale) => set(zoomAt(paint().view, middle(), scale)),
      reveal: (elementId, bottom = 0) => {
        const element = paint().scene?.elements.find((e) => e.id === elementId);
        if (!element) return;
        const { view, size: screen } = paint();
        const at = toScreenPoint(view, element);
        const height = screen.height - bottom;
        const margin = 60;
        const inside =
          at.x > margin && at.x < screen.width - margin && at.y > margin && at.y < height - margin;
        if (inside) return;
        set({
          ...view,
          x: screen.width / 2 - element.x * view.scale,
          y: height / 2 - element.y * view.scale,
        });
      },
      approach: (elementId) => {
        const element = paint().scene?.elements.find((e) => e.id === elementId);
        const { view, size: screen } = paint();
        // A chair under 24 px is no target for a finger.
        if (!element || view.scale * 40 >= 24) return;
        const scale = REFERENCE_SCALE * 1.1;
        set({
          scale,
          x: screen.width / 2 - element.x * scale,
          y: screen.height / 2 - element.y * scale,
        });
      },
      center: () => toPlanPoint(paint().view, middle()),
      targetAt: (clientX, clientY) => {
        const element = container.current!;
        if (!element.contains(document.elementFromPoint(clientX, clientY))) return null;
        const { element: found, seat } = gestures.current!.hit(
          gestures.current!.local({ clientX, clientY }),
        );
        if (!found || found.seatCount === 0) return null;
        return { elementId: found.id, seatIndex: seat?.seatIndex };
      },
      markDrop: (target) => {
        paint().marks.dropSeat =
          target?.seatIndex !== undefined
            ? { elementId: target.elementId, seatIndex: target.seatIndex }
            : null;
        paint().marks.dropTable =
          target && target.seatIndex === undefined ? target.elementId : null;
        top.current?.batchDraw();
      },
      seatOnScreen: (seat) => {
        const element = paint().scene?.elements.find((e) => e.id === seat.elementId);
        const at = element && seatsOf(element)[seat.seatIndex];
        if (!at) return null;
        const box = container.current!.getBoundingClientRect();
        const screen = toScreenPoint(paint().view, at);
        return { x: box.left + screen.x, y: box.top + screen.y };
      },
      abort: () => gestures.current?.abort() ?? false,
    };
  }, []);

  return (
    <div
      ref={container}
      role="application"
      tabIndex={0}
      aria-label={props.label}
      aria-describedby={props.describedBy}
      data-testid="floor-canvas"
      data-ready={ready && size.width > 0 ? 'true' : 'false'}
      className="absolute inset-0 touch-none overflow-hidden outline-offset-[-2px] select-none"
    >
      {size.width > 0 ? (
        <Stage width={size.width} height={size.height} listening={false}>
          <Layer ref={base} listening={false}>
            <Shape sceneFunc={draw.base} listening={false} perfectDrawEnabled={false} />
          </Layer>
          <Layer ref={top} listening={false}>
            <Shape sceneFunc={draw.top} listening={false} perfectDrawEnabled={false} />
          </Layer>
        </Stage>
      ) : null}
    </div>
  );
}
