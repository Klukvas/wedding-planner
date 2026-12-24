/**
 * How a photograph lies in a frame it has to fill: scaled to cover it, with the point the couple
 * chose brought to the middle of what can be seen, and never moved so far that an edge shows.
 *
 * Guest pages do this in CSS (crop.css), which knows the size of the frame without a
 * script. This is the same rule in numbers, so that it can be tested for any shape; a browser
 * test holds the two together.
 */
import type { Focus } from '@wp/core/contracts/site';

interface Size {
  width: number;
  height: number;
}

/** `hidden` is what something lays over the foot of the frame. */
export function coverCrop(frame: Size, image: Size, focus: Focus, hidden = 0) {
  const ratio = image.width / image.height;
  const width = Math.max(frame.width, frame.height * ratio);
  const height = Math.max(frame.height, frame.width / ratio);
  const place = (room: number, size: number, share: number, seen: number) =>
    Math.min(0, Math.max(room - size, seen / 2 - share * size));
  return {
    x: place(frame.width, width, focus.x, frame.width),
    y: place(frame.height, height, focus.y, frame.height - hidden),
    width,
    height,
  };
}

/**
 * Where the picture has no height to spare, a chosen point this low would stay under a plate
 * laid across the foot of it. Then the plate goes below the picture instead.
 */
export const seamClear = (focus: Focus | undefined) => !focus || focus.y <= 0.6;

/** Below this on its shorter side a photograph is blurred on a phone screen. */
const SHARP_SIDE = 600;

export const tooSmall = ({ width, height }: Size) => Math.min(width, height) < SHARP_SIDE;
