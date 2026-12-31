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
    // The dark menu, tab bar and foot under a studio colour must not stay burgundy: they take the
    // studio colour darkened towards the deepest ink, with near-white text and the soft accent
    // as the plate of the current item.
    '--palette-dark': `color-mix(in srgb, ${hex} 30%, var(--color-ink-active))`,
    '--palette-dark-raised': `color-mix(in srgb, ${hex} 42%, var(--color-ink-active))`,
    '--palette-dark-line': `color-mix(in srgb, ${hex} 30%, var(--color-text-secondary))`,
    '--palette-dark-control': `color-mix(in srgb, ${hex} 25%, var(--color-control))`,
    '--palette-on-dark': 'var(--color-surface-group)',
    '--palette-on-dark-muted': 'var(--color-line)',
    '--palette-plate': 'var(--color-accent-soft)',
    '--palette-plate-text': 'var(--color-accent-soft-text)',
  };
}

export const accentStyle = (color: string | null) => accentVars(color) as CSSProperties;
