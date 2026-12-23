/** Bitmaps of elements, redrawn only when what they show or the zoom has really changed. */
import { drawElement, extentOf, labelsOf, lookKey, type ElementLook } from './draw';
import type { Theme } from './theme';

export interface Sprite {
  canvas: HTMLCanvasElement;
  /** Placement relative to the element's centre, in centimetres. */
  x: number;
  y: number;
  width: number;
  height: number;
  key: string;
  resolution: number;
}

/** A bitmap side is never longer than this, however far the plan is zoomed in. */
const MAX_SIDE = 1600;

export class SpriteCache {
  private readonly sprites = new Map<string, Sprite>();

  constructor(private theme: Theme) {}

  setTheme(theme: Theme): void {
    this.theme = theme;
    this.sprites.clear();
  }

  clear(): void {
    this.sprites.clear();
  }

  /** `resolution` is device pixels per centimetre that the screen shows now. */
  get(look: ElementLook, resolution: number): Sprite {
    const id = look.element.id;
    const key = lookKey(look);
    const old = this.sprites.get(id);
    if (old && old.key === key) {
      const ratio = resolution / old.resolution;
      if (ratio < 1.15 && ratio > 0.6) return old;
    }
    const labels = labelsOf(look, this.theme);
    const box = extentOf(look, labels);
    const width = box.maxX - box.minX;
    const height = box.maxY - box.minY;
    const scale = Math.min(resolution, MAX_SIDE / Math.max(width, height));
    const canvas = old?.canvas ?? document.createElement('canvas');
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(scale, 0, 0, scale, -box.minX * scale, -box.minY * scale);
    drawElement(ctx, look, labels, this.theme);
    const sprite = { canvas, x: box.minX, y: box.minY, width, height, key, resolution };
    this.sprites.set(id, sprite);
    return sprite;
  }

  peek(id: string): Sprite | undefined {
    return this.sprites.get(id);
  }

  prune(ids: ReadonlySet<string>): void {
    for (const id of this.sprites.keys()) if (!ids.has(id)) this.sprites.delete(id);
  }
}
