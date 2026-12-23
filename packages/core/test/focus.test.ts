import { describe, expect, it } from 'vitest';
import { focusSchema, siteImageSchema } from '../src/contracts/site.js';
import { focusOf } from '../src/site/media.js';

const image = { id: 'a', src: '/a', widths: [480], alt: '' };

describe('what a crop keeps in view', () => {
  it('is the upper third of an upright photo and the middle of any other', () => {
    expect(focusOf({ width: 800, height: 1200 })).toEqual({ x: 0.5, y: 1 / 3 });
    expect(focusOf({ width: 1200, height: 800 })).toEqual({ x: 0.5, y: 0.5 });
    expect(focusOf({ width: 800, height: 800 })).toEqual({ x: 0.5, y: 0.5 });
  });

  it('is the chosen point once there is one', () => {
    const focus = { x: 0, y: 1 };
    expect(focusOf({ width: 800, height: 1200, focus })).toBe(focus);
  });

  it('is optional in a picture and stays inside it', () => {
    expect(siteImageSchema.parse({ ...image, width: 1, height: 1 }).focus).toBeUndefined();
    expect(focusSchema.safeParse({ x: -0.1, y: 0 }).success).toBe(false);
    expect(focusSchema.safeParse({ x: 0, y: 1.1 }).success).toBe(false);
  });
});
