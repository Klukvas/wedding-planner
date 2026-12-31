import { HEX_COLOR, softAccent } from '@wp/core/brand/color';
import type { CSSProperties } from 'react';

/** Text on the tinted fill needs more contrast than the accent itself has there. */
const darker = (hex: string) =>
  `#${[1, 3, 5]
    .map((i) =>
      Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.72)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

/** Token overrides of a studio accent; empty when there is none. */
export function accentVars(color: string | null): Record<string, string> {
  const hex = color?.toLowerCase();
  if (!hex || !HEX_COLOR.test(hex)) return {};
  return {
    '--color-accent': hex,
    '--color-accent-soft': softAccent(hex),
    '--color-accent-soft-text': darker(hex),
    '--palette-action': 'var(--color-text)',
    '--palette-action-hover': 'var(--color-ink-hover)',
    '--palette-action-active': 'var(--color-ink-active)',
    '--palette-link': hex,
    '--palette-nav': 'var(--color-text)',
    '--palette-focus': hex,
  };
}

export const accentStyle = (color: string | null) => accentVars(color) as CSSProperties;
