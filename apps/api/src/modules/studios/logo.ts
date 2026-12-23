/** An uploaded logo is never stored as sent: only a fresh raster made from its pixels. */
import { AppError } from '@wp/core/errors';
import sharp from 'sharp';

const MAX_INPUT_PIXELS = 16_000_000;
const MAX_INPUT_SIDE = 8000;
const MIN_SIDE = 16;
const BOX = { width: 640, height: 320 };

export interface Logo {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * Checked by signature before the image library sees the file, so that SVG and the other
 * formats it can read are never parsed.
 */
function isRaster(bytes: Buffer): boolean {
  const starts = (signature: number[], at = 0) =>
    signature.every((byte, i) => bytes[at + i] === byte);
  return (
    starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
    starts([0xff, 0xd8, 0xff]) ||
    (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8))
  );
}

export async function encodeLogo(bytes: Buffer): Promise<Logo> {
  if (!isRaster(bytes)) throw new AppError('unsupported_file');
  const open = () => sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });
  const unreadable = () => {
    throw new AppError('unsupported_file', 'The image cannot be read');
  };
  // The header alone tells the size, before any pixel is decoded.
  const { width = 0, height = 0 } = await sharp(bytes).metadata().catch(unreadable);
  if (width > MAX_INPUT_SIDE || height > MAX_INPUT_SIDE || width * height > MAX_INPUT_PIXELS) {
    throw new AppError('payload_too_large', 'The image has too many pixels');
  }
  if (width < MIN_SIDE || height < MIN_SIDE) {
    throw new AppError('validation_failed', 'The image is too small', [
      { path: 'file', message: 'image_too_small' },
    ]);
  }
  const { data, info } = await open()
    .autoOrient()
    .resize({ ...BOX, fit: 'inside', withoutEnlargement: true })
    .png()
    .timeout({ seconds: 10 })
    .toBuffer({ resolveWithObject: true })
    .catch(unreadable);
  return { data, width: info.width, height: info.height };
}
