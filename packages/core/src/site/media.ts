/** Sizes every uploaded or generated picture is re-encoded to. */
export const IMAGE_WIDTHS = [480, 960, 1600] as const;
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
