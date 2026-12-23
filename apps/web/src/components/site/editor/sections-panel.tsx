'use client';

import { albumUrlSchema, DRESS_COLOR_LIMIT, type SectionSetting } from '@wp/core/contracts/site';
import { normalizeSections } from '@wp/core/site/sections';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Switch } from '@/components/ui/switch';
import { useUnsavedChanges } from '@/lib/unsaved';
import { getTemplate } from '@/templates/registry';
import { resolveTheme } from '@/templates/theme';
import { TextField } from './text-field';
import type { PanelProps } from './types';
import type { SiteDraft } from './use-site-draft';

const sendable = (value: string) => !value.trim() || albumUrlSchema.safeParse(value.trim()).success;

/** The album link as typed, held by the editor rather than the tab so switching forgets nothing. */
export function useAlbumForm({ view, state, change }: SiteDraft) {
  // Null follows what is saved, so a partner's link shows up; `from` is what the typing began on.
  const [typed, setTyped] = useState<{ value: string; from: string | null } | null>(null);
  const [left, setLeft] = useState(false);
  const invalid = typed !== null && !sendable(typed.value);
  useUnsavedChanges(invalid);

  return {
    invalid,
    shows: left && invalid,
    value: typed?.value ?? view.photoAlbumUrl ?? '',
    onValueChange(value: string) {
      const from = typed ? typed.from : view.photoAlbumUrl;
      if (!sendable(value)) return setTyped({ value, from });
      const url = value.trim() || null;
      const seen = state.photoAlbumUrl === from ? state : { ...state, photoAlbumUrl: from };
      change({ photoAlbumUrl: url }, seen);
      setTyped({ value, from: url });
    },
    onBlur() {
      setLeft(true);
      setTyped((now) => (now && !sendable(now.value) ? now : null));
    },
  };
}

export function SectionsPanel({
  draft,
  album,
}: PanelProps & { album: ReturnType<typeof useAlbumForm> }) {
  const t = useTranslations('site.editor.sections');
  const { view, change } = draft;
  const sections = normalizeSections(view.sections);

  const move = (from: number, to: number) => {
    const list = [...sections];
    list.splice(to, 0, ...list.splice(from, 1));
    change({ sections: list });
  };
  const toggle = (key: SectionSetting['key'], enabled: boolean) =>
    change({
      sections: sections.map((section) => (section.key === key ? { key, enabled } : section)),
    });

  const colors = view.dressColors;
  const tokens = resolveTheme(getTemplate(view.templateKey).tokens, view.tokens).tokens;

  return (
    <div className="grid gap-7">
      <div>
        <h2 className="font-medium">{t('legend')}</h2>
        <p className="mb-2 text-caption text-text-muted">{t('hint')}</p>
        <ul className="divide-y divide-line border-y border-line">
          {sections.map((section, i) => {
            const name = t(`names.${section.key}`);
            return (
              <li key={section.key} className="flex items-center gap-1 py-0.5">
                <Switch
                  label={name}
                  checked={section.enabled}
                  onChange={(event) => toggle(section.key, event.target.checked)}
                  className="mr-2 min-w-0 flex-1"
                />
                <IconButton
                  icon={ArrowUp}
                  label={t('up', { name })}
                  disabled={i === 0}
                  onClick={() => move(i, i - 1)}
                />
                <IconButton
                  icon={ArrowDown}
                  label={t('down', { name })}
                  disabled={i === sections.length - 1}
                  onClick={() => move(i, i + 1)}
                />
              </li>
            );
          })}
        </ul>
      </div>

      <Switch
        label={t('envelope')}
        hint={t('envelopeHint')}
        checked={view.envelopeEnabled}
        onChange={(event) => change({ envelopeEnabled: event.target.checked })}
      />

      <fieldset className="min-w-0">
        <legend className="mb-2 font-medium">{t('dressColors')}</legend>
        <div className="flex flex-wrap items-center gap-3">
          {colors.map((color, i) => (
            <span key={i} className="inline-flex items-center">
              <input
                type="color"
                value={color}
                aria-label={t('color', { n: i + 1 })}
                onChange={(event) =>
                  change({
                    dressColors: colors.map((c, j) => (j === i ? event.target.value : c)),
                  })
                }
                className="size-11 cursor-pointer rounded-full border border-line-strong bg-surface p-1 [&::-moz-color-swatch]:rounded-full [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
              />
              <IconButton
                icon={X}
                size="sm"
                label={t('removeColor', { n: i + 1 })}
                onClick={() => change({ dressColors: colors.filter((_, j) => j !== i) })}
              />
            </span>
          ))}
          {colors.length < DRESS_COLOR_LIMIT ? (
            <Button
              icon={Plus}
              size="sm"
              onClick={() => change({ dressColors: [...colors, tokens.accent] })}
            >
              {t('addColor')}
            </Button>
          ) : null}
        </div>
      </fieldset>

      <TextField
        label={t('album')}
        hint={t('albumHint')}
        type="url"
        inputMode="url"
        max={2000}
        value={album.value}
        error={album.shows ? t('albumError') : undefined}
        onBlur={album.onBlur}
        onValueChange={album.onValueChange}
      />
    </div>
  );
}
