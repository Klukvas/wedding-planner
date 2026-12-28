/**
 * Pointer, wheel and pinch on the plan. Hit testing is pure geometry from core, so no canvas
 * node listens to anything, and nothing goes through React while the pointer moves.
 */
import type { ElementDto } from '@wp/core/contracts/floor';
import {
  boundsOf,
  CHAIR_SIZE_CM,
  isTableType,
  collisionBetween,
  createSnapIndex,
  createSpatialGrid,
  snapMove,
  unionBox,
  type Box,
  type ElementType,
  type Point,
  type SnapIndex,
} from '@wp/core/floor';
import type { SeatRef } from '@wp/core/seating';
import type { FloorEngine } from '@/lib/floor/engine';
import { resizedFrom, rotationTowards, type HandleKind } from '@/lib/floor/handles';
import type { Painter, Scene } from '@/lib/floor/painter';
import { hitPlan, pressTarget, type Under } from '@/lib/floor/pick';
import type { UiStore } from '@/lib/floor/ui-store';
import { toPlanPoint, zoomAt, type View } from '@/lib/floor/view';
import type { Lifted } from './lifted';

export interface SeatHit extends SeatRef {
  guestId: string | null;
}

export interface GestureHooks {
  /** Moving and reshaping elements. */
  canBuild: () => boolean;
  canSeat: () => boolean;
  /** Repaints both layers at once, at the view of now. */
  repaint: () => void;
  paintTop: () => void;
  /** Shows a view in the middle of a gesture, without repainting when that will do. */
  follow: () => void;
  /** Moves close enough to a table for its chairs to be told apart by a finger. */
  approach: (elementId: string) => void;
  /** A carried guest was put where nobody can sit. */
  refused: () => void;
  viewSettled: (view: View) => void;
  hover: (hit: SeatHit | null) => void;
  chooseSeat: (seat: SeatRef) => void;
  tapTable: (elementId: string) => void;
  place: (type: ElementType, at: Point) => void;
  dragGuest: (hit: SeatHit, event: PointerEvent) => void;
  guestAt: (seat: SeatRef) => string | null;
}

interface Pointer {
  x: number;
  y: number;
}

type Mode =
  | { kind: 'idle' }
  | {
      kind: 'press';
      at: Pointer;
      view: View;
      element: ElementDto | null;
      seat: SeatHit | null;
      shift: boolean;
    }
  | { kind: 'pan'; at: Pointer; view: View }
  | { kind: 'pinch'; middle: Pointer; distance: number; view: View }
  | {
      kind: 'move';
      from: Point;
      items: ElementDto[];
      box: Box;
      index: SnapIndex;
      grid: ReturnType<typeof createSpatialGrid>;
      others: Map<string, ElementDto>;
      delta: Point;
      /** The dragged elements as the plan last showed them, to notice a partner's change. */
      seen: string;
    }
  | { kind: 'resize'; element: ElementDto; handle: Exclude<HandleKind, 'rotate'>; from: Point }
  | { kind: 'rotate'; element: ElementDto }
  | { kind: 'marquee'; from: Point; base: string[] };

const SETTLE_MS = 160;
/** A finger needs a chair this large; a tap on a smaller one zooms in first. */
export const TOUCH_SEAT_PX = 24;

export class Gestures {
  private mode: Mode = { kind: 'idle' };
  private readonly pointers = new Map<number, Pointer>();
  private settle: ReturnType<typeof setTimeout> | undefined;
  private coarse = false;
  spaceHeld = false;
  /** The latest movement that is still to be shown, and the frame that will show it. */
  private latest: PointerEvent | null = null;
  private frame = 0;

  constructor(
    private readonly surface: HTMLElement,
    private readonly painter: Painter,
    private readonly engine: FloorEngine,
    private readonly ui: UiStore,
    private readonly lifted: Lifted,
    private readonly hooks: GestureHooks,
  ) {
    surface.addEventListener('pointerdown', this.down);
    surface.addEventListener('pointermove', this.move);
    surface.addEventListener('pointerup', this.up);
    surface.addEventListener('pointercancel', this.cancel);
    surface.addEventListener('pointerleave', this.leave);
    surface.addEventListener('wheel', this.wheel, { passive: false });
    surface.addEventListener('contextmenu', this.menu);
  }

  destroy(): void {
    clearTimeout(this.settle);
    this.forget();
    const s = this.surface;
    s.removeEventListener('pointerdown', this.down);
    s.removeEventListener('pointermove', this.move);
    s.removeEventListener('pointerup', this.up);
    s.removeEventListener('pointercancel', this.cancel);
    s.removeEventListener('pointerleave', this.leave);
    s.removeEventListener('wheel', this.wheel);
    s.removeEventListener('contextmenu', this.menu);
  }

  /** Escape: forget what is being dragged. */
  abort(): boolean {
    const busy = this.mode.kind !== 'idle' && this.mode.kind !== 'press';
    this.forget();
    this.mode = { kind: 'idle' };
    this.drop();
    return busy;
  }

  /** True while something is held: editing it by other means has to wait. */
  get busy(): boolean {
    return this.painter.drag !== null || this.mode.kind === 'marquee';
  }

  /** Back from the lifted copy to the plan, in one frame. */
  private drop(): void {
    this.painter.drag = null;
    this.painter.marks.marquee = null;
    this.hooks.repaint();
    this.lifted.clear();
  }

  setView(view: View, gesture = false): void {
    this.painter.view = view;
    this.painter.gesture = gesture;
    if (gesture && !this.painter.drag) this.hooks.follow();
    else {
      // Something in the hand stays under it, so it is redrawn with the plan.
      this.hooks.repaint();
      if (this.mode.kind === 'move') this.lifted.draw(this.mode.delta);
      else this.lifted.draw();
      this.lifted.update();
    }
    clearTimeout(this.settle);
    if (!gesture) return this.hooks.viewSettled(view);
    this.settle = setTimeout(() => {
      this.painter.gesture = false;
      this.hooks.repaint();
      this.hooks.viewSettled(this.painter.view);
    }, SETTLE_MS);
  }

  /** The plan changed under a drag: a partner's edit shows in what is held too. */
  planChanged(): void {
    const mode = this.mode;
    const scene = this.painter.scene;
    if (mode.kind !== 'move' || !this.painter.drag || !scene) return;
    Object.assign(mode, neighbours(scene, new Set(mode.items.map((e) => e.id))));
    const seen = looksOf(scene, mode.items);
    if (seen === mode.seen) return;
    mode.seen = seen;
    this.painter.drag.elements = this.moved(mode);
    this.lifted.draw(mode.delta);
  }

  private moved(mode: Extract<Mode, { kind: 'move' }>): ElementDto[] {
    const now = new Map(this.painter.scene!.elements.map((e) => [e.id, e]));
    return mode.items.map((item) => ({
      ...(now.get(item.id) ?? item),
      x: item.x + mode.delta.x,
      y: item.y + mode.delta.y,
    }));
  }

  local(event: { clientX: number; clientY: number }): Pointer {
    const box = this.surface.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  /** What lies under a screen point; chairs win over table tops of their neighbours. */
  hit(at: Pointer): { element: ElementDto | null; seat: SeatHit | null } {
    const scene = this.painter.scene;
    if (!scene) return { element: null, seat: null };
    return this.withGuest(hitPlan(scene.elements, this.painter.view, at, this.coarse));
  }

  /** The same, or a handle of the selected element. */
  private target(at: Pointer) {
    const scene = this.painter.scene;
    const { selection } = this.ui.getState();
    const only = this.hooks.canBuild() && selection.length === 1 ? selection[0] : undefined;
    const selected = scene?.elements.find((e) => e.id === only && !e.locked) ?? null;
    const found = pressTarget(scene?.elements ?? [], this.painter.view, at, this.coarse, selected);
    return { ...this.withGuest(found), handle: found.handle };
  }

  private withGuest({ element, seat }: Under): {
    element: ElementDto | null;
    seat: SeatHit | null;
  } {
    return { element, seat: seat && { ...seat, guestId: this.hooks.guestAt(seat) } };
  }

  private readonly menu = (event: Event) => event.preventDefault();

  private readonly down = (event: PointerEvent) => {
    this.flush();
    this.coarse = event.pointerType !== 'mouse';
    // The handles are drawn where this pointer will find them.
    if (this.painter.coarse !== this.coarse) {
      this.painter.coarse = this.coarse;
      this.hooks.paintTop();
    }
    const at = this.local(event);
    this.pointers.set(event.pointerId, at);
    this.surface.setPointerCapture(event.pointerId);
    this.surface.focus({ preventScroll: true });
    this.hooks.hover(null);
    if (this.pointers.size === 2) {
      this.abort();
      const [a, b] = [...this.pointers.values()];
      this.mode = {
        kind: 'pinch',
        middle: { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 },
        distance: Math.max(1, Math.hypot(a!.x - b!.x, a!.y - b!.y)),
        view: this.painter.view,
      };
      return;
    }
    if (this.pointers.size > 2) return;
    const view = this.painter.view;
    const { tool, selection } = this.ui.getState();
    if (event.button === 1 || tool === 'hand' || this.spaceHeld) {
      this.mode = { kind: 'pan', at, view };
      return;
    }
    if (event.button !== 0) return;
    if (tool !== 'select') {
      this.mode = { kind: 'press', at, view, element: null, seat: null, shift: false };
      return;
    }
    const { element, seat, handle } = this.target(at);
    if (handle && element) {
      this.mode =
        handle === 'rotate'
          ? { kind: 'rotate', element }
          : { kind: 'resize', element, handle, from: toPlanPoint(view, at) };
      return;
    }
    const shift = event.shiftKey;
    // A mouse selects as it presses, so one gesture picks up and moves; a finger only on release.
    if (element && !seat && !this.coarse && this.hooks.canBuild()) {
      if (!selection.includes(element.id) && !shift) this.ui.setState({ selection: [element.id] });
    }
    this.mode = { kind: 'press', at, view, element, seat, shift };
  };

  private readonly move = (event: PointerEvent) => {
    if (!this.pointers.has(event.pointerId)) {
      if (event.pointerType === 'mouse') this.hover(this.local(event));
      return;
    }
    const at = this.local(event);
    this.pointers.set(event.pointerId, at);
    const mode = this.mode;
    if (mode.kind === 'press') {
      if (Math.hypot(at.x - mode.at.x, at.y - mode.at.y) < (this.coarse ? 9 : 4)) return;
      // At once: a guest drag takes this very event over.
      return this.begin(mode, event);
    }
    // At once too: from the first movement on, the keyboard has to leave the table alone.
    if ((mode.kind === 'resize' || mode.kind === 'rotate') && !this.painter.drag) {
      return this.apply(at, event);
    }
    // A mouse can report several times per frame; only where it is by then needs showing.
    this.latest = event;
    this.frame ||= requestAnimationFrame(this.flush);
  };

  private forget(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.latest = null;
  }

  /** Shows the movement not shown yet. Whatever acts on the gesture calls this first. */
  private readonly flush = () => {
    const event = this.latest;
    this.forget();
    if (!event || !this.pointers.has(event.pointerId)) return;
    // A banner can move the canvas between the event and this frame.
    const at = this.local(event);
    this.pointers.set(event.pointerId, at);
    this.apply(at, event);
  };

  private apply(at: Pointer, event: PointerEvent): void {
    const mode = this.mode;
    if (mode.kind === 'pinch') {
      if (this.pointers.size < 2) return;
      const [a, b] = [...this.pointers.values()];
      const middle = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
      const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const zoomed = zoomAt(mode.view, mode.middle, (mode.view.scale * distance) / mode.distance);
      this.setView(
        {
          scale: zoomed.scale,
          x: zoomed.x + middle.x - mode.middle.x,
          y: zoomed.y + middle.y - mode.middle.y,
        },
        true,
      );
    } else if (mode.kind === 'pan') {
      this.setView(
        { ...mode.view, x: mode.view.x + at.x - mode.at.x, y: mode.view.y + at.y - mode.at.y },
        true,
      );
    } else if (mode.kind === 'move') {
      this.drag(mode, toPlanPoint(this.painter.view, at), event.altKey);
    } else if (mode.kind === 'resize') {
      const point = toPlanPoint(this.painter.view, at);
      const step = this.ui.getState().snap ? (this.painter.scene?.plan.gridCm ?? 10) : 5;
      const size = resizedFrom(mode.element, mode.handle, mode.from, point, step);
      this.reshape({ ...mode.element, ...size });
    } else if (mode.kind === 'rotate') {
      const point = toPlanPoint(this.painter.view, at);
      this.reshape({
        ...mode.element,
        rotation: rotationTowards(mode.element, point, event.shiftKey),
      });
    } else if (mode.kind === 'marquee') {
      this.marquee(mode, toPlanPoint(this.painter.view, at));
    }
  }

  /** The pointer has travelled: decide what this press was the start of. */
  private begin(mode: Extract<Mode, { kind: 'press' }>, event: PointerEvent): void {
    const { tool, selection } = this.ui.getState();
    const pan = () => (this.mode = { kind: 'pan', at: mode.at, view: mode.view });
    if (tool !== 'select') return void pan();
    const from = toPlanPoint(mode.view, mode.at);
    if (mode.seat?.guestId && this.hooks.canSeat() && !this.coarse) {
      this.mode = { kind: 'idle' };
      this.pointers.delete(event.pointerId);
      this.surface.releasePointerCapture(event.pointerId);
      this.hooks.dragGuest(mode.seat, event);
      return;
    }
    const element = mode.element;
    const movable =
      element &&
      this.hooks.canBuild() &&
      !element.locked &&
      (!this.coarse || selection.includes(element.id));
    if (element && movable) {
      const ids = selection.includes(element.id) ? selection : [element.id];
      if (!selection.includes(element.id)) this.ui.setState({ selection: ids });
      this.startMove(ids, from);
      return;
    }
    if (!element && !this.coarse) {
      this.mode = { kind: 'marquee', from, base: mode.shift ? selection : [] };
      return;
    }
    pan();
  }

  private startMove(ids: readonly string[], from: Point): void {
    const scene = this.painter.scene!;
    const chosen = new Set(ids);
    const items = scene.elements.filter((e) => chosen.has(e.id) && !e.locked);
    if (items.length === 0) return;
    this.mode = {
      kind: 'move',
      from,
      items,
      box: items.map((e) => boundsOf(e, { seats: false })).reduce(unionBox),
      ...neighbours(scene, new Set(items.map((e) => e.id))),
      delta: { x: 0, y: 0 },
      seen: looksOf(scene, items),
    };
    this.painter.drag = {
      elements: items,
      guides: [],
      distances: [],
      collisions: [],
      reshaping: false,
    };
    this.hooks.repaint();
    this.lifted.draw();
    this.lifted.update();
  }

  private drag(mode: Extract<Mode, { kind: 'move' }>, to: Point, free: boolean): void {
    const scene = this.painter.scene!;
    let dx = to.x - mode.from.x;
    let dy = to.y - mode.from.y;
    let guides: ReturnType<typeof snapMove> | null = null;
    if (this.ui.getState().snap && !free) {
      const box = {
        minX: mode.box.minX + dx,
        maxX: mode.box.maxX + dx,
        minY: mode.box.minY + dy,
        maxY: mode.box.maxY + dy,
      };
      guides = snapMove(mode.index, box, {
        grid: scene.plan.gridCm,
        threshold: 7 / this.painter.view.scale,
      });
      dx += guides.dx;
      dy += guides.dy;
    } else {
      dx = Math.round(dx);
      dy = Math.round(dy);
    }
    mode.delta = { x: dx, y: dy };
    const elements = this.moved(mode);
    const collisions: Box[] = [];
    for (const element of elements) {
      if (element.type === 'dance_floor') continue;
      for (const id of mode.grid.query(boundsOf(element))) {
        const other = mode.others.get(id)!;
        if (other.type !== 'dance_floor' && collisionBetween(element, other) === 'overlap') {
          collisions.push(boundsOf(other));
        }
      }
    }
    this.painter.drag = {
      elements,
      guides: guides?.guides ?? [],
      distances: guides?.distances ?? [],
      collisions,
      reshaping: false,
    };
    this.lifted.follow(mode.delta);
    this.lifted.update();
  }

  private reshape(element: ElementDto): void {
    const starting = !this.painter.drag;
    this.painter.drag = {
      elements: [element],
      guides: [],
      distances: [],
      collisions: [],
      reshaping: true,
    };
    if (starting) this.hooks.repaint();
    this.lifted.draw();
  }

  private marquee(mode: Extract<Mode, { kind: 'marquee' }>, to: Point): void {
    const box = {
      minX: Math.min(mode.from.x, to.x),
      minY: Math.min(mode.from.y, to.y),
      maxX: Math.max(mode.from.x, to.x),
      maxY: Math.max(mode.from.y, to.y),
    };
    this.painter.marks.marquee = box;
    const inside = (this.painter.scene?.elements ?? [])
      .filter((e) => e.x >= box.minX && e.x <= box.maxX && e.y >= box.minY && e.y <= box.maxY)
      .map((e) => e.id);
    const next = [...new Set([...mode.base, ...inside])];
    if (next.join() !== this.ui.getState().selection.join()) this.ui.setState({ selection: next });
    this.lifted.update();
  }

  private readonly up = (event: PointerEvent) => {
    // A layout change after the last frame need not produce another pointermove.
    if (this.mode.kind === 'move' && this.pointers.has(event.pointerId)) this.latest = event;
    this.flush();
    if (!this.pointers.delete(event.pointerId)) return;
    const mode = this.mode;
    if (mode.kind === 'pinch') {
      if (this.pointers.size < 2) {
        const [rest] = [...this.pointers.values()];
        this.mode = rest ? { kind: 'pan', at: rest, view: this.painter.view } : { kind: 'idle' };
      }
      return;
    }
    this.mode = { kind: 'idle' };
    if (mode.kind === 'press') this.tap(mode);
    else if (mode.kind === 'move') {
      const moved = this.moved(mode);
      this.painter.drag = null;
      this.engine.commitGesture(mode.items, moved, ['x', 'y']);
      this.drop();
    } else if (mode.kind === 'resize' || mode.kind === 'rotate') {
      const next = this.painter.drag?.elements[0];
      this.painter.drag = null;
      if (next) {
        this.engine.commitGesture(
          [mode.element],
          [next],
          mode.kind === 'rotate' ? ['rotation'] : ['type', 'shapeParams', 'w', 'h', 'seatCount'],
        );
      }
      this.drop();
    } else if (mode.kind === 'marquee') this.drop();
  };

  private tap(mode: Extract<Mode, { kind: 'press' }>): void {
    const { tool, carry, selection } = this.ui.getState();
    if (tool !== 'select' && tool !== 'hand') {
      this.hooks.place(tool, toPlanPoint(mode.view, mode.at));
      return;
    }
    const { element, seat } = mode;
    if (seat && this.coarse && CHAIR_SIZE_CM * mode.view.scale < TOUCH_SEAT_PX) {
      if (!carry) this.ui.setState({ selection: [seat.elementId], seat: null });
      return this.hooks.approach(seat.elementId);
    }
    if (seat && (this.hooks.canSeat() || carry)) {
      this.hooks.chooseSeat({ elementId: seat.elementId, seatIndex: seat.seatIndex });
      return;
    }
    if (carry) {
      if (element && isTableType(element.type)) return this.hooks.tapTable(element.id);
      return this.hooks.refused();
    }
    if (!element) {
      if (!mode.shift) this.ui.setState({ selection: [], seat: null });
      return;
    }
    if (mode.shift) {
      this.ui.setState({
        selection: selection.includes(element.id)
          ? selection.filter((id) => id !== element.id)
          : [...selection, element.id],
      });
      return;
    }
    this.ui.setState({ selection: [element.id], seat: null });
    this.hooks.tapTable(element.id);
  }

  private readonly cancel = (event: PointerEvent) => {
    this.pointers.delete(event.pointerId);
    this.abort();
  };

  private readonly leave = () => {
    this.hooks.hover(null);
  };

  private hover(at: Pointer): void {
    if (this.ui.getState().tool !== 'select' || this.spaceHeld) {
      this.surface.style.cursor =
        this.ui.getState().tool === 'hand' || this.spaceHeld ? 'grab' : 'crosshair';
      return this.hooks.hover(null);
    }
    const { element, seat, handle } = this.target(at);
    if (handle) {
      this.surface.style.cursor = handle === 'rotate' ? 'grab' : 'nwse-resize';
      return this.hooks.hover(null);
    }
    this.surface.style.cursor = seat
      ? 'pointer'
      : element
        ? this.hooks.canBuild() && !element.locked
          ? 'move'
          : 'pointer'
        : 'default';
    this.hooks.hover(seat);
  }

  private readonly wheel = (event: WheelEvent) => {
    event.preventDefault();
    this.flush();
    const at = this.local(event);
    const view = this.painter.view;
    // A mouse wheel steps in whole lines without sideways movement; a trackpad scrolls finely.
    const notch =
      event.deltaMode !== 0 ||
      (event.deltaX === 0 && Math.abs(event.deltaY) >= 50 && Number.isInteger(event.deltaY));
    if (event.ctrlKey || event.metaKey || notch) {
      const rate = event.ctrlKey && !notch ? 0.01 : 0.0015;
      const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaY;
      this.setView(zoomAt(view, at, view.scale * Math.exp(-delta * rate)), true);
      return;
    }
    this.setView({ ...view, x: view.x - event.deltaX, y: view.y - event.deltaY }, true);
  };
}

/** What a drag snaps to and may run into: everything that stays where it is. */
function neighbours(scene: Scene, dragged: ReadonlySet<string>) {
  const rest = scene.elements.filter((e) => !dragged.has(e.id));
  return {
    index: createSnapIndex(
      rest.map((e) => ({ id: e.id, box: boundsOf(e, { seats: false }) })),
      scene.plan,
    ),
    grid: createSpatialGrid(rest.map((e) => ({ id: e.id, box: boundsOf(e) }))),
    others: new Map(rest.map((e) => [e.id, e])),
  };
}

/** What the given elements look like now: their revision and who sits there. */
const looksOf = (scene: Scene, items: readonly ElementDto[]): string =>
  items
    .map((item) => {
      const now = scene.elements.find((e) => e.id === item.id);
      const seats = [...(scene.occupancy.get(item.id) ?? [])].map(([i, o]) => `${i}${o.guestId}`);
      return `${now?.revision}:${seats.join()}`;
    })
    .join();
