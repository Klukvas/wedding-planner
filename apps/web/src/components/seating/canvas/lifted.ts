/**
 * What moves with the pointer, kept off the two plan-sized canvases, whose every repaint is a
 * slow frame on a modest machine: the picked up elements are drawn once into a small canvas and
 * then only translated by CSS; guides, warnings and the selection box are plain boxes.
 */
import { boundsOf, unionBox, type Point } from '@wp/core/floor';
import { handleLayout } from '@/lib/floor/handles';
import type { Labels, Painter } from '@/lib/floor/painter';
import { toScreenPoint } from '@/lib/floor/view';

const CHIP =
  'rounded-s text-center text-micro font-medium leading-4.5 whitespace-nowrap text-text-on-ink tabular-nums';

export class Lifted {
  private readonly canvas = document.createElement('canvas');
  private readonly marks = document.createElement('div');
  /** Where the dragged elements stood when the canvas was drawn. */
  private from: Point = { x: 0, y: 0 };
  private used = 0;
  private readonly measure = document.createElement('canvas').getContext('2d')!;
  private readonly font: string;

  constructor(
    host: HTMLElement,
    private readonly painter: Painter,
    private readonly labels: () => Labels,
  ) {
    this.canvas.className = 'absolute top-0 left-0 will-change-transform';
    this.canvas.hidden = true;
    host.replaceChildren(this.canvas, this.marks);
    this.font = `500 11px ${getComputedStyle(host).fontFamily}`;
  }

  /** Draws `painter.drag` where it is now; `delta` is how far it has been moved already. */
  draw(delta: Point = { x: 0, y: 0 }): void {
    const { drag, view, size, dpr } = this.painter;
    if (!drag) return;
    const box = drag.elements.map((e) => boundsOf(e)).reduce(unionBox);
    // Room around the elements for the handles and the size chip.
    const handles = handleLayout(this.painter.coarse);
    const pad = handles.pad + handles.stem + 24;
    const a = toScreenPoint(view, { x: box.minX, y: box.minY });
    const b = toScreenPoint(view, { x: box.maxX, y: box.maxY });
    // A large group zoomed far in would need an enormous canvas; half a screen around is enough.
    const left = Math.floor(Math.max(a.x - pad, -size.width / 2));
    const top = Math.floor(Math.max(a.y - pad, -size.height / 2));
    const right = Math.ceil(Math.min(b.x + pad, size.width * 1.5));
    const bottom = Math.ceil(Math.min(b.y + pad, size.height * 1.5));
    const width = Math.max(1, right - left);
    const height = Math.max(1, bottom - top);
    this.from = delta;
    this.canvas.width = Math.ceil(width * dpr);
    this.canvas.height = Math.ceil(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.canvas.style.left = `${left}px`;
    this.canvas.style.top = `${top}px`;
    this.canvas.style.transform = '';
    this.canvas.hidden = false;
    this.painter.paintLifted(this.canvas.getContext('2d')!, { x: left, y: top });
  }

  follow(delta: Point): void {
    const { scale } = this.painter.view;
    const x = (delta.x - this.from.x) * scale;
    const y = (delta.y - this.from.y) * scale;
    this.canvas.style.transform = `translate(${x}px, ${y}px)`;
  }

  /** Snap guides, distances, overlaps and the selection box as they are now. */
  update(): void {
    this.used = 0;
    const { drag, view, marks } = this.painter;
    const at = (x: number, y: number) => toScreenPoint(view, { x, y });
    for (const box of drag?.collisions ?? []) {
      const a = at(box.minX, box.minY);
      const b = at(box.maxX, box.maxY);
      this.box('border-2 border-warn', a, b.x - a.x, b.y - a.y);
      this.chip('bg-warn', `! ${this.labels().problem('overlap')}`, (a.x + b.x) / 2, a.y);
    }
    for (const guide of drag?.guides ?? []) {
      const upright = guide.axis === 'x';
      const a = upright ? at(guide.at, guide.from) : at(guide.from, guide.at);
      const b = upright ? at(guide.at, guide.to) : at(guide.to, guide.at);
      this.box(
        upright ? 'border-l border-dashed border-guide' : 'border-t border-dashed border-guide',
        a,
        upright ? 1 : b.x - a.x,
        upright ? b.y - a.y : 1,
      );
    }
    for (const distance of drag?.distances ?? []) {
      const along = distance.axis === 'x';
      const a = along ? at(distance.from, distance.cross) : at(distance.cross, distance.from);
      const b = along ? at(distance.to, distance.cross) : at(distance.cross, distance.to);
      if (Math.hypot(b.x - a.x, b.y - a.y) < 18) continue;
      this.line(a, along ? b.x - a.x : 1, along ? 1 : b.y - a.y);
      for (const end of [a, b]) {
        const tick = { x: end.x - (along ? 0 : 5), y: end.y - (along ? 5 : 0) };
        this.line(tick, along ? 1 : 10, along ? 10 : 1);
      }
      const text = this.labels().distance(Math.round(distance.to - distance.from));
      this.chip(
        distance.equal ? 'bg-guide' : 'bg-text',
        distance.equal ? `= ${text}` : text,
        (a.x + b.x) / 2,
        (a.y + b.y) / 2,
      );
    }
    if (marks.marquee) {
      const a = at(marks.marquee.minX, marks.marquee.minY);
      const b = at(marks.marquee.maxX, marks.marquee.maxY);
      this.box('border border-accent bg-accent/10', a, b.x - a.x, b.y - a.y);
    }
    const nodes = this.marks.children;
    for (let i = this.used; i < nodes.length; i += 1) (nodes[i] as HTMLElement).hidden = true;
  }

  clear(): void {
    this.canvas.hidden = true;
    this.update();
  }

  /**
   * The next pooled box or chip, written to only where something changed: a new position alone
   * is applied by the compositor, without style of the rest, layout or repainting.
   */
  private put(className: string, transform: string, width: number, height: number, text = '') {
    let node = this.marks.children[this.used] as HTMLDivElement | undefined;
    if (!node) this.marks.append((node = document.createElement('div')));
    this.used += 1;
    // Its own layer and its own layout, whatever it holds.
    const look = `absolute top-0 left-0 origin-top-left will-change-transform contain-strict ${className}`;
    if (node.hidden) node.hidden = false;
    if (node.className !== look) node.className = look;
    if (node.textContent !== text) node.textContent = text;
    const { style } = node;
    if (style.width !== `${width}px`) style.width = `${width}px`;
    if (style.height !== `${height}px`) style.height = `${height}px`;
    style.transform = transform;
  }

  private box(look: string, at: Point, width: number, height: number): void {
    this.put(look, `translate(${at.x}px,${at.y}px)`, Math.round(width), Math.round(height));
  }

  /** A solid line, stretched by the compositor rather than laid out at its length. */
  private line(at: Point, width: number, height: number): void {
    this.put('bg-guide', `translate(${at.x}px,${at.y}px) scale(${width},${height})`, 1, 1);
  }

  private chip(fill: string, text: string, x: number, y: number): void {
    this.measure.font = this.font;
    const width = Math.ceil(this.measure.measureText(text).width) + 12;
    const at = `translate(${Math.round(x - width / 2)}px,${Math.round(y - 9)}px)`;
    this.put(`${CHIP} ${fill}`, at, width, 18, text);
  }
}
