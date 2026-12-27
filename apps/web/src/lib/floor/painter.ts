/**
 * Paints the plan onto the two canvas layers. The lower layer holds everything at rest, the
 * upper one the editor's own marks. Neither is repainted while something is dragged or the view
 * moves: the dragged elements have a small canvas of their own, and the layers are moved and
 * scaled by CSS until the gesture ends.
 */
import type { ElementDto, PlanDto } from '@wp/core/contracts/floor';
import type { SeatRef, Violation } from '@wp/core/seating';
import {
  boundsOf,
  seatsOf,
  unionBox,
  type Box,
  type Distance,
  type Guide,
  type Point,
} from '@wp/core/floor';
import { frameOf, handleLayout, handlePoints, RESIZE_HANDLES } from './handles';
import { CHAIR_DRAW_RADIUS, type ElementLook } from './draw';
import type { SpriteCache } from './sprites';
import type { Theme } from './theme';
import { nameFont, pixelSize, toScreenPoint, type View } from './view';
import { hallShapeOf } from './hall-outline';
import type { Occupancy } from './scene';

export interface Scene {
  plan: PlanDto;
  /** In draw order. */
  elements: ElementDto[];
  occupancy: Occupancy;
  selection: ReadonlySet<string>;
  violations: readonly Violation[];
  /** Elements through the walls or on top of each other, found once per change of the plan. */
  problems: ReadonlyMap<string, 'out' | 'overlap'>;
  captions: Partial<Record<ElementDto['type'], string>>;
  grid: boolean;
  /** Handles show only where the person may reshape. */
  editable: boolean;
}

export interface DragState {
  /** Elements as they are being dragged or reshaped, replacing the ones at rest. */
  elements: ElementDto[];
  guides: Guide[];
  distances: Distance[];
  collisions: Box[];
  /** Size or angle changes, so the bitmaps have to follow. */
  reshaping: boolean;
}

export interface Marks {
  marquee: Box | null;
  dropSeat: SeatRef | null;
  dropTable: string | null;
  /** The chair being filled from the chooser. */
  seat: SeatRef | null;
}

export interface Labels {
  /** "180 см", formatted for the language. */
  size: (element: ElementDto) => string;
  distance: (cm: number) => string;
  /** Said in words, so that the colour of a mark is not the only cue. */
  problem: (kind: 'out' | 'overlap') => string;
}

const EMPTY: ElementLook['seats'] = new Map();

/** The walls of the hall as the current path. */
function traceOutline(ctx: CanvasRenderingContext2D, outline: readonly Point[]): void {
  ctx.beginPath();
  outline.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
}
const HANDLE_PX = 8;

export class Painter {
  /** What the person sees now. */
  view: View = { scale: 0.5, x: 0, y: 0 };
  /** What the canvas layers show; behind `view` while they are only moved by CSS. */
  drawn: View = this.view;
  /** The layers reach this many pixels beyond each edge, so that a pan has something to show. */
  margin = 0;
  /** Plan to pixels of the canvas being painted. */
  private frame: View = this.view;
  scene: Scene | null = null;
  drag: DragState | null = null;
  marks: Marks = { marquee: null, dropSeat: null, dropTable: null, seat: null };
  /** The last pointer was a finger, so the handles stand further out. */
  coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  /** While zooming or panning, element bitmaps are scaled, never redrawn. */
  gesture = false;
  dpr = 1;
  size = { width: 0, height: 0 };

  constructor(
    public theme: Theme,
    private readonly sprites: SpriteCache,
    private readonly labels: Labels,
  ) {}

  lookOf(element: ElementDto): ElementLook {
    const scene = this.scene!;
    return {
      element,
      seats: scene.occupancy.get(element.id) ?? EMPTY,
      font: nameFont(this.frame.scale),
      px: pixelSize(this.frame.scale),
      selected: scene.selection.has(element.id),
      caption: scene.captions[element.type] ?? '',
    };
  }

  private visibleBox(margin = 160): Box {
    const { scale, x, y } = this.frame;
    return {
      minX: -x / scale - margin,
      minY: -y / scale - margin,
      maxX: (this.size.width + 2 * this.margin - x) / scale + margin,
      maxY: (this.size.height + 2 * this.margin - y) / scale + margin,
    };
  }

  private onLayer(): void {
    const { scale, x, y } = this.drawn;
    this.frame = { scale, x: x + this.margin, y: y + this.margin };
  }

  private sprite(ctx: CanvasRenderingContext2D, element: ElementDto, reuse: boolean) {
    const sprite =
      (reuse ? this.sprites.peek(element.id) : undefined) ??
      this.sprites.get(this.lookOf(element), this.frame.scale * this.dpr);
    ctx.drawImage(
      sprite.canvas,
      element.x + sprite.x,
      element.y + sprite.y,
      sprite.width,
      sprite.height,
    );
  }

  private applyView(ctx: CanvasRenderingContext2D) {
    const { scale, x, y } = this.frame;
    const d = this.dpr;
    ctx.setTransform(scale * d, 0, 0, scale * d, x * d, y * d);
  }

  private paintHall(ctx: CanvasRenderingContext2D) {
    const { plan, grid } = this.scene!;
    const { outline, box } = hallShapeOf(plan);
    const px = 1 / this.frame.scale;
    traceOutline(ctx, outline);
    ctx.fillStyle = this.theme.wall;
    ctx.fill();
    if (grid) {
      ctx.save();
      ctx.clip();
      // A step that would be closer than 9 px is drawn every few steps instead.
      let step = plan.gridCm;
      while (step * this.frame.scale < 9) step *= 5;
      // Lines stay on whole steps from the corner of the room, annexes included.
      const first = (from: number) => Math.floor(from / step) * step + step;
      ctx.beginPath();
      for (let x = first(box.minX); x < box.maxX; x += step) {
        ctx.moveTo(x, box.minY);
        ctx.lineTo(x, box.maxY);
      }
      for (let y = first(box.minY); y < box.maxY; y += step) {
        ctx.moveTo(box.minX, y);
        ctx.lineTo(box.maxX, y);
      }
      ctx.lineWidth = px;
      ctx.strokeStyle = this.theme.lineSoft;
      ctx.stroke();
      ctx.restore();
      traceOutline(ctx, outline);
    }
    ctx.lineWidth = Math.max(4, 2 * px);
    ctx.strokeStyle = this.theme.text;
    ctx.stroke();
  }

  paintBase(ctx: CanvasRenderingContext2D): void {
    if (!this.scene) return;
    this.onLayer();
    ctx.save();
    this.applyView(ctx);
    this.paintHall(ctx);
    const visible = this.visibleBox();
    const moving = new Set(this.drag?.elements.map((e) => e.id));
    for (const element of this.scene.elements) {
      if (moving.has(element.id)) continue;
      const reach = Math.max(element.w, element.h) / 2 + 120;
      if (
        element.x + reach < visible.minX ||
        element.x - reach > visible.maxX ||
        element.y + reach < visible.minY ||
        element.y - reach > visible.maxY
      ) {
        continue;
      }
      this.sprite(ctx, element, this.gesture);
    }
    if (!this.drag) this.paintProblems(ctx);
    ctx.restore();
  }

  /** Elements through the walls, elements on top of each other and broken rules. */
  private paintProblems(ctx: CanvasRenderingContext2D) {
    const { elements, violations, problems } = this.scene!;
    const px = 1 / this.frame.scale;
    for (const element of elements) {
      const problem = problems.get(element.id);
      if (!problem) continue;
      const box = boundsOf(element);
      ctx.setLineDash([6 * px, 4 * px]);
      ctx.lineWidth = 1.5 * px;
      ctx.strokeStyle = problem === 'out' ? this.theme.danger : this.theme.warn;
      ctx.strokeRect(box.minX, box.minY, box.maxX - box.minX, box.maxY - box.minY);
      ctx.setLineDash([]);
    }
    const byId = new Map(elements.map((e) => [e.id, e]));
    for (const violation of violations) {
      const points = violation.seats.flatMap((seat) => {
        const element = byId.get(seat.elementId);
        const at = element && seatsOf(element)[seat.seatIndex];
        return at ? [{ at, table: element }] : [];
      });
      ctx.setLineDash([8 * px, 6 * px]);
      ctx.lineWidth = 1.8 * px;
      ctx.strokeStyle = this.theme.danger;
      for (let i = 1; i < points.length; i += 1) {
        const a = points[i - 1]!;
        const b = points[i]!;
        const mx = (a.at.x + b.at.x) / 2;
        const my = (a.at.y + b.at.y) / 2;
        // Bowed away from the table so that the line does not cross the names.
        const ox = mx - (a.table.x + b.table.x) / 2;
        const oy = my - (a.table.y + b.table.y) / 2;
        const length = Math.hypot(ox, oy) || 1;
        ctx.beginPath();
        ctx.moveTo(a.at.x, a.at.y);
        ctx.quadraticCurveTo(mx + (ox / length) * 70, my + (oy / length) * 70, b.at.x, b.at.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const placed: { x: number; y: number; width: number }[] = [];
    for (const element of elements) {
      const problem = problems.get(element.id);
      if (!problem) continue;
      const box = boundsOf(element);
      const at = toScreenPoint(this.frame, { x: (box.minX + box.maxX) / 2, y: box.maxY });
      const text = `! ${this.labels.problem(problem)}`;
      // Under the element, and under its handles and size when selected.
      const below = this.scene!.selection.has(element.id) ? handleLayout(this.coarse).pad + 36 : 12;
      ctx.font = `500 11px ${this.theme.ui}`;
      const width = ctx.measureText(text).width + 12;
      let y = at.y + below;
      // Neighbours that overlap would otherwise write their chips over each other.
      while (
        placed.some((p) => Math.abs(p.x - at.x) < (p.width + width) / 2 && Math.abs(p.y - y) < 20)
      ) {
        y += 20;
      }
      placed.push({ x: at.x, y, width });
      this.chip(ctx, text, at.x, y, problem === 'out' ? this.theme.danger : this.theme.warn);
    }
  }

  private chip(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    fill: string = this.theme.text,
  ) {
    ctx.font = `500 11px ${this.theme.ui}`;
    const width = ctx.measureText(text).width + 12;
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(Math.round(x - width / 2), Math.round(y - 9), Math.round(width), 18, 3);
    ctx.fill();
    ctx.fillStyle = this.theme.onInk;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
  }

  /**
   * True when the upper layer would be blank. It is then taken off the screen: a plan-sized
   * canvas costs time in every frame just by being there.
   */
  get topBlank(): boolean {
    const { dropSeat, dropTable, seat } = this.marks;
    if (dropSeat || dropTable || seat) return false;
    return Boolean(this.drag) || !this.scene?.elements.some((e) => this.scene!.selection.has(e.id));
  }

  paintTop(ctx: CanvasRenderingContext2D): void {
    if (!this.scene) return;
    this.onLayer();
    ctx.save();
    this.applyView(ctx);
    this.paintSeatMarks(ctx);
    // From here on in screen pixels.
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // What is being dragged carries its own outline.
    if (!this.drag) this.paintSelection(ctx, this.scene.elements);
    ctx.restore();
  }

  /**
   * The dragged elements with their outline, for a canvas of their own whose top left corner is
   * at `origin` on the screen.
   */
  paintLifted(ctx: CanvasRenderingContext2D, origin: { x: number; y: number }): void {
    if (!this.scene || !this.drag) return;
    const { scale, x, y } = this.view;
    this.frame = { scale, x: x - origin.x, y: y - origin.y };
    ctx.save();
    this.applyView(ctx);
    for (const element of this.drag.elements) this.sprite(ctx, element, !this.drag.reshaping);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.paintSelection(ctx, this.drag.elements);
    ctx.restore();
  }

  private paintSeatMarks(ctx: CanvasRenderingContext2D) {
    const px = 1 / this.frame.scale;
    const { dropSeat, dropTable, seat } = this.marks;
    const elementOf = (id: string) => this.scene!.elements.find((e) => e.id === id);
    for (const ref of [dropSeat, seat]) {
      if (!ref) continue;
      const element = elementOf(ref.elementId);
      const at = element && seatsOf(element)[ref.seatIndex];
      if (!at) continue;
      ctx.beginPath();
      ctx.arc(at.x, at.y, CHAIR_DRAW_RADIUS + 6, 0, Math.PI * 2);
      ctx.lineWidth = Math.max(4, 2.5 * px);
      ctx.strokeStyle = this.theme.accent;
      ctx.stroke();
    }
    const table = dropTable ? elementOf(dropTable) : undefined;
    if (table) {
      const box = boundsOf(table);
      ctx.setLineDash([8 * px, 5 * px]);
      ctx.lineWidth = 2 * px;
      ctx.strokeStyle = this.theme.accent;
      ctx.beginPath();
      ctx.roundRect(
        box.minX - 8,
        box.minY - 8,
        box.maxX - box.minX + 16,
        box.maxY - box.minY + 16,
        table.type === 'round' ? (box.maxX - box.minX) / 2 + 8 : 24,
      );
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  private paintSelection(ctx: CanvasRenderingContext2D, elements: readonly ElementDto[]) {
    const scene = this.scene!;
    const selected = elements.filter((e) => scene.selection.has(e.id));
    if (selected.length === 0) return;
    const to = (p: { x: number; y: number }) => toScreenPoint(this.frame, p);
    const { scale } = this.frame;
    ctx.strokeStyle = this.theme.accent;

    if (selected.length > 1) {
      for (const element of selected) this.outline(ctx, element);
      const box = selected.map((e) => boundsOf(e)).reduce(unionBox);
      const a = to({ x: box.minX, y: box.minY });
      const b = to({ x: box.maxX, y: box.maxY });
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(a.x - 4, a.y - 4, b.x - a.x + 8, b.y - a.y + 8);
      ctx.setLineDash([]);
      return;
    }

    const element = selected[0]!;
    const handles = scene.editable && !element.locked;
    const { pad, stem } = handles ? handleLayout(this.coarse) : { pad: 0, stem: 0 };
    this.outline(ctx, element, pad / scale);
    const frame = frameOf(element);
    const halfW = frame.halfW + pad / scale;
    const halfH = frame.halfH + pad / scale;
    const points = handlePoints(element, stem / scale, pad / scale);
    if (handles) {
      const top = to(points.n);
      const rotate = to(points.rotate);
      ctx.beginPath();
      ctx.moveTo(top.x, top.y);
      ctx.lineTo(rotate.x, rotate.y);
      ctx.stroke();
      ctx.fillStyle = this.theme.surface;
      ctx.beginPath();
      ctx.arc(rotate.x, rotate.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      for (const kind of RESIZE_HANDLES) {
        const p = to(points[kind]);
        ctx.fillRect(p.x - HANDLE_PX / 2, p.y - HANDLE_PX / 2, HANDLE_PX, HANDLE_PX);
        ctx.strokeRect(p.x - HANDLE_PX / 2, p.y - HANDLE_PX / 2, HANDLE_PX, HANDLE_PX);
      }
    }
    const centre = to(element);
    const angle = (element.rotation * Math.PI) / 180;
    const half = Math.abs(Math.sin(angle)) * halfW + Math.abs(Math.cos(angle)) * halfH;
    this.chip(ctx, this.labels.size(element), centre.x, centre.y + half * scale + 16);
  }

  /** `pad` widens the frame, in plan centimetres, to where the handles stand. */
  private outline(ctx: CanvasRenderingContext2D, element: ElementDto, pad = 0) {
    const frame = frameOf(element);
    const halfW = frame.halfW + pad;
    const halfH = frame.halfH + pad;
    const centre = toScreenPoint(this.frame, element);
    ctx.save();
    ctx.translate(centre.x, centre.y);
    ctx.rotate((element.rotation * Math.PI) / 180);
    ctx.lineWidth = 1;
    const w = halfW * this.frame.scale;
    const h = halfH * this.frame.scale;
    ctx.strokeRect(-w, -h, w * 2, h * 2);
    ctx.restore();
  }
}
