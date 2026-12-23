import { FONT_PAIRS } from '@wp/config/fonts';
import { TEMPLATE_THEMES } from '@wp/core/site/templates';
import { describe, expect, it } from 'vitest';
import { longestWordEm, textEm } from '../src/lib/fit';
import { METRICS } from '../src/lib/fit-metrics';

describe('the fitted width of names', () => {
  it('takes an indent from the room of the indented name alone', () => {
    const plain = longestWordEm(['Максиміліан', 'Ян'], 'noto-serif-display');
    expect(longestWordEm(['Максиміліан', 'Ян'], 'noto-serif-display', [0, 0.3])).toBe(plain);
    expect(longestWordEm(['Ян', 'Максиміліан'], 'noto-serif-display', [0, 0.3])).toBeCloseTo(
      plain + 0.3,
      3,
    );
  });

  it('knows the italic of every face the poster sets names in', () => {
    for (const id of TEMPLATE_THEMES.poster.fontPairs) {
      const { display } = FONT_PAIRS.find((pair) => pair.id === id)!;
      const italic = `${display}:italic`;
      expect(METRICS[italic], italic).toBeDefined();
      // The italic runs wider: measured as upright, a name is given more size than it has room for.
      expect(textEm('Віолетта', italic)).toBeGreaterThan(textEm('Віолетта', display) * 1.05);
    }
  });
});
