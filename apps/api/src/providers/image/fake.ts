import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { GeneratedImage, ImageProvider, ImageRequest } from './image.js';

const PAPER = ['#f7f3ec', '#f4efe6', '#f8f5f0'];
const WASHES = ['#8a9a82', '#b98a7a', '#9a8fa8', '#7f94a6', '#b9a06c', '#a9857f'];

/** Soft abstract washes derived from the prompt: deterministic, and never any text. */
export class FakeImage implements ImageProvider {
  readonly name = 'fake';

  async generate({ prompt, width, height }: ImageRequest): Promise<GeneratedImage> {
    const hash = createHash('sha256').update(prompt).digest();
    const byte = (index: number) => hash[index % hash.length]!;
    const shapes = Array.from({ length: 7 }, (_, i) => {
      const cx = (byte(i * 4) / 255) * width;
      const cy = (byte(i * 4 + 1) / 255) * height;
      const radius = (0.12 + byte(i * 4 + 2) / 1020) * Math.min(width, height);
      const fill = WASHES[byte(i * 4 + 3) % WASHES.length];
      return `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${fill}" fill-opacity="0.22"/>`;
    }).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <rect width="100%" height="100%" fill="${PAPER[byte(0) % PAPER.length]}"/>${shapes}</svg>`;
    const data = await sharp(Buffer.from(svg)).png().toBuffer();
    return { data, mimeType: 'image/png', width, height };
  }
}
