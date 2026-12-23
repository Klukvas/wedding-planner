/**
 * Paints the plan onto the two canvas layers. The lower layer holds everything at rest, the
 * upper one only what moves and the editor's own marks, so a drag repaints one bitmap and a few
 * lines instead of the whole hall.
 */
import type { ElementDto, PlanDto } from '@wp/core/contracts/floor';
import type { SeatRef, Violation } from '@wp/core/seating';
import { boundsOf, seatsOf, unionBox, type Box, type Distance, type Guide } from '@wp/core/floor';
import { frameOf, handlePoints, RESIZE_HANDLES } from './handles';
import { CHAIR_DRAW_RADIUS, type ElementLook } from './draw';
import type { SpriteCache } from './sprites';
import type { Theme } from './theme';
import { nameFont, toScreenPoint, type View } from './view';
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
  /** Size or angle changes, so the bitmap has to follow. */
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
}

const EMPTY: ElementLook['seats'] = new Map();
const HANDLE_PX = 8;
export const ROTATE_STEM_PX = 22;

export class Painter {
  view: View = { scale: 0.5, x: 0, y: 0 };
  scene: Scene | null = null;
  drag: DragState | null = null;
  marks: Marks = { marquee: null, dropSeat: null, dropTable: null, seat: null };
  /** While zooming or panning, bitmaps are scaled, never redrawn. */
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
      font: nameFont(this.view.scale),
      selected: scene.selection.has(element.id),
      caption: scene.captions[element.type] ?? '',
    };
  }

  private visibleBox(margin = 160): Box {
    const { scale, x, y } = this.view;
    return {
      minX: -x / scale - margin,
      minY: -y / scale - margin,
      maxX: (this.size.width - x) / scale + margin,
      maxY: (this.size.height - y) / scale + margin,
    };
  }

  private sprite(ctx: CanvasRenderingContext2D, element: ElementDto, reuse: boolean) {
    const sprite =
      (reuse ? this.sprites.peek(element.id) : undefined) ??
      this.sprites.get(this.lookOf(element), this.view.scale * this.dpr);
    ctx.drawImage(
      sprite.canvas,
      element.x + sprite.x,
      element.y + sprite.y,
      sprite.width,
      sprite.height,
    );
  }

  private applyView(ctx: CanvasRenderingContext2D) {
    const { scale, x, y } = this.view;
    const d = this.dpr;
    ctx.setTransform(scale * d, 0, 0, scale * d, x * d, y * d);
  }

  private paintHall(ctx: CanvasRenderingContext2D) {
    const { plan, grid } = this.scene!;
    const px = 1 / this.view.scale;
    ctx.fillStyle = this.theme.wall;
    ctx.fillRect(0, 0, plan.widthCm, plan.heightCm);
    if (grid) {
      // A step that would be closer than 9 px is drawn every few steps instead.
      let step = plan.gridCm;
      while (step * this.view.scale < 9) step *= 5;
      ctx.beginPath();
      for (let x = step; x < plan.widthCm; x += step) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, plan.heightCm);
      }
      for (let y = step; y < plan.heightCm; y += step) {
        ctx.moveTo(0, y);
        ctx.lineTo(plan.widthCm, y);
      }
      ctx.lineWidth = px;
      ctx.strokeStyle = this.theme.lineSoft;
      ctx.stroke();
    }
    ctx.lineWidth = Math.max(4, 2 * px);
    ctx.strokeStyle = this.theme.text;
    ctx.strokeRect(0, 0, plan.widthCm, plan.heightCm);
  }

  paintBase(ctx: CanvasRenderingContext2D): void {
    if (!this.scene) return;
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
    const px = 1 / this.view.scale;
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

  paintTop(ctx: CanvasRenderingContext2D): void {
    const scene = this.scene;
    if (!scene) return;
    ctx.save();
    this.applyView(ctx);
    const px = 1 / this.view.scale;
    for (const element of this.drag?.elements ?? []) {
      this.sprite(ctx, element, !this.drag!.reshaping);
    }

    for (const box of this.drag?.collisions ?? []) {
      ctx.lineWidth = 2 * px;
      ctx.strokeStyle = this.theme.warn;
      ctx.strokeRect(box.minX, box.minY, box.maxX - box.minX, box.maxY - box.minY);
    }
    this.paintSeatMarks(ctx);

    // From here on in screen pixels.
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.paintGuides(ctx);
    this.paintSelection(ctx);
    const { marquee } = this.marks;
    if (marquee) {
      const a = toScreenPoint(this.view, { x: marquee.minX, y: marquee.minY });
      const b = toScreenPoint(this.view, { x: marquee.maxX, y: marquee.maxY });
      ctx.globalAlpha = 0.1;
      ctx.fillStyle = this.theme.accent;
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      ctx.strokeStyle = this.theme.accent;
      ctx.strokeRect(a.x + 0.5, a.y + 0.5, b.x - a.x, b.y - a.y);
    }
    ctx.restore();
  }

  private paintSeatMarks(ctx: CanvasRenderingContext2D) {
    const px = 1 / this.view.scale;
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

  private paintGuides(ctx: CanvasRenderingContext2D) {
    if (!this.drag) return;
    const to = (x: number, y: number) => toScreenPoint(this.view, { x, y });
    ctx.strokeStyle = this.theme.guide;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (const guide of this.drag.guides) {
      const a = guide.axis === 'x' ? to(guide.at, guide.from) : to(guide.from, guide.at);
      const b = guide.axis === 'x' ? to(guide.at, guide.to) : to(guide.to, guide.at);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const distance of this.drag.distances) {
      const along = distance.axis === 'x';
      const a = along ? to(distance.from, distance.cross) : to(distance.cross, distance.from);
      const b = along ? to(distance.to, distance.cross) : to(distance.cross, distance.to);
      if (Math.hypot(b.x - a.x, b.y - a.y) < 18) continue;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      for (const end of [a, b]) {
        ctx.moveTo(end.x - (along ? 0 : 5), end.y - (along ? 5 : 0));
        ctx.lineTo(end.x + (along ? 0 : 5), end.y + (along ? 5 : 0));
      }
      ctx.stroke();
      const text = this.labels.distance(Math.round(distance.to - distance.from));
      this.chip(
        ctx,
        distance.equal ? `= ${text}` : text,
        (a.x + b.x) / 2,
        (a.y + b.y) / 2,
        distance.equal ? this.theme.guide : this.theme.text,
      );
    }
  }

  private paintSelection(ctx: CanvasRenderingContext2D) {
    const scene = this.scene!;
    const selected = (this.drag?.elements ?? [])
      .concat(
        scene.elements.filter(
          (e) => scene.selection.has(e.id) && !this.drag?.elements.some((d) => d.id === e.id),
        ),
      )
      .filter((e) => scene.selection.has(e.id));
    if (selected.length === 0) return;
    const to = (p: { x: number; y: number }) => toScreenPoint(this.view, p);
    const { scale } = this.view;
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
    this.outline(ctx, element);
    const { halfW, halfH } = frameOf(element);
    const points = handlePoints(element, ROTATE_STEM_PX / scale);
    if (scene.editable && !element.locked) {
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

  private outline(ctx: CanvasRenderingContext2D, element: ElementDto) {
    const { halfW, halfH } = frameOf(element);
    const centre = toScreenPoint(this.view, element);
    ctx.save();
    ctx.translate(centre.x, centre.y);
    ctx.rotate((element.rotation * Math.PI) / 180);
    ctx.lineWidth = 1;
    const w = halfW * this.view.scale;
    const h = halfH * this.view.scale;
    ctx.strokeRect(-w, -h, w * 2, h * 2);
    ctx.restore();
  }
}
