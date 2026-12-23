import type { Focus } from '../contracts/site.js';

/**
 * Sizes every uploaded or generated picture is re-encoded to. 750 and 1200 serve a picture as
 * wide as a phone at 2x and 3x, which would otherwise download the next step up.
 */
export const IMAGE_WIDTHS = [480, 750, 960, 1200, 1600] as const;
export const IMAGE_FORMATS = ['avif', 'webp'] as const;
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

/** Variants of a picture whose largest one is `width` pixels wide; never upscaled. */
export function widthsFor(width: number): number[] {
  const largest = Math.min(width, IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1]!);
  return [...IMAGE_WIDTHS.filter((w) => w < largest), largest];
}

export const GALLERY_LIMIT = 24;
/** Uploads and generated pictures a wedding may keep at once. */
export const SITE_FILE_LIMIT = 80;

/**
 * What a crop keeps in view. Faces sit in the upper third of an upright photograph, so that is
 * the default there; wider pictures are cropped around their middle.
 */
export function focusOf(image: { width: number; height: number; focus?: Focus }): Focus {
  return image.focus ?? { x: 0.5, y: image.height > image.width ? 1 / 3 : 0.5 };
}
