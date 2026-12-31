'use client';

import { FONT_PAIRS, FONT_WHITELIST } from '@wp/config/fonts';
import { resolveTheme } from '@wp/core/site/theme';
import type { ThemeTokens } from '@wp/core/contracts/site';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/inline-error';
import { getTemplate } from '@/templates/registry';
import { templateLook, themeStyle } from '@/templates/scope';
import type { PanelProps } from './types';

const COLOR_KEYS = ['bg', 'paper', 'ink', 'inkMuted', 'accent', 'rule'] as const;
const sameColors = (a: ThemeTokens, b: ThemeTokens) =>
  COLOR_KEYS.every((key) => a[key].toLowerCase() === b[key].toLowerCase());

const family = (key: string) => FONT_WHITELIST.find((font) => font.key === key)!.family;

export function StylePanel({ draft }: PanelProps) {
  const t = useTranslations('site.editor.style');
  const { view, change } = draft;
  const template = getTemplate(view.templateKey);
  const { fontPair, ...colors } = view.tokens;
  const wanted = { ...template.tokens, ...colors };
  const resolved = resolveTheme(template.tokens, view.tokens);
  const currentPair =
    fontPair && template.fontPairs.includes(fontPair) ? fontPair : template.fontPair;

  return (
    <div className="grid gap-7">
      <fieldset className="min-w-0">
        <legend className="mb-2 font-medium">{t('palette')}</legend>
        <div className="grid max-w-104 grid-cols-4 gap-2">
          {template.palettes.map((palette, i) => (
            <label key={palette.id} className="cursor-pointer">
              <input
                type="radio"
                name="palette"
                checked={sameColors(wanted, palette.tokens)}
                onChange={() => change({ tokens: { ...palette.tokens, fontPair } })}
                aria-label={t('paletteName', { n: i + 1 })}
                className="peer sr-only"
              />
              <span
                aria-hidden="true"
                className="grid aspect-[3/4] place-items-center rounded-m p-2 shadow-[0_0_0_1px_var(--color-line-strong)] peer-checked:shadow-[0_0_0_2px_var(--color-text)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-accent"
                style={{ background: palette.tokens.bg }}
              >
                <span
                  className="grid size-full place-content-center justify-items-center gap-1.5 border"
                  style={{ background: palette.tokens.paper, borderColor: palette.tokens.rule }}
                >
                  <span
                    className="font-display text-display-s"
                    style={{ color: palette.tokens.ink }}
                  >
                    Aa
                  </span>
                  <span className="h-0.5 w-6" style={{ background: palette.tokens.accent }} />
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <label className="flex min-h-11 items-center justify-between gap-4">
          <span className="font-medium">{t('accent')}</span>
          <input
            type="color"
            value={resolved.tokens.accent}
            onChange={(event) => change({ tokens: { ...view.tokens, accent: event.target.value } })}
            aria-describedby="accent-hint"
            className="h-11 w-16 cursor-pointer rounded-m border border-line-strong bg-surface p-1"
          />
        </label>
        <p id="accent-hint" className="text-caption text-text-muted">
          {t('accentHint')}
        </p>
        {resolved.adjusted.length > 0 || resolved.refused ? (
          <Notice tone="warn" role="status" className="mt-2">
            {t('adjusted')}
          </Notice>
        ) : null}
      </div>

      <fieldset className="min-w-0">
        <legend className="mb-2 font-medium">{t('fontPair')}</legend>
        <div className="grid gap-2">
          {template.fontPairs.map((id) => {
            const pair = FONT_PAIRS.find((entry) => entry.id === id)!;
            const look = templateLook(template, { fontPair: id });
            return (
              <label
                key={id}
                className="block cursor-pointer rounded-l border border-line-strong bg-surface px-4 py-3 has-checked:border-accent has-checked:shadow-[inset_0_0_0_1px_var(--color-accent)] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
              >
                <input
                  type="radio"
                  name="font-pair"
                  checked={id === currentPair}
                  onChange={() => change({ tokens: { ...view.tokens, fontPair: id } })}
                  className="sr-only"
                />
                <span style={themeStyle(look)} className="block">
                  <span
                    className="block truncate text-display-s leading-tight"
                    style={{
                      fontFamily: 'var(--inv-display)',
                      fontWeight: 'var(--inv-display-weight)',
                    }}
                  >
                    {view.wedding.partner1Name} & {view.wedding.partner2Name}
                  </span>
                  <span
                    className="block text-small text-text-muted"
                    style={{ fontFamily: 'var(--inv-text)' }}
                  >
                    {family(pair.display)} · {family(pair.text)}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {Object.keys(view.tokens).length > 0 ? (
        <Button
          variant="quiet"
          onClick={() => change({ tokens: {} })}
          className="justify-self-start"
        >
          {t('reset')}
        </Button>
      ) : null}
    </div>
  );
}
