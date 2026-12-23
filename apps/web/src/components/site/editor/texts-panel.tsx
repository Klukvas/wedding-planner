'use client';

import { LOCALES, type Locale } from '@wp/config/locales';
import {
  FAQ_LIMIT,
  TEXT_LIMITS,
  type InvitationTexts,
  type TextField as TextKey,
} from '@wp/core/contracts/site';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { longDate } from '@/lib/format';
import { useUnsavedChanges } from '@/lib/unsaved';
import { followFaq, written, type ShownQuestion } from './merge';
import { TextField } from './text-field';
import type { PanelProps } from './types';
import type { SiteDraft } from './use-site-draft';

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-4">
      <h2 className="border-b border-line-strong pb-2 font-display text-display-s">{title}</h2>
      {children}
    </section>
  );
}

type Shown = readonly ShownQuestion[];

/**
 * The questions as typed, held by the editor rather than the tab: a half-written pair is only
 * here, and must survive a look at another tab or language.
 */
export function useFaqForm({ view, change }: SiteDraft) {
  const [typed, setTyped] = useState<Partial<Record<Locale, Shown>>>({});
  const items = (locale: Locale) => followFaq(typed[locale] ?? [], view.content[locale]?.faq ?? []);
  const incomplete = LOCALES.some((locale) =>
    items(locale).some((item) => !written(item) && (item.question.trim() || item.answer.trim())),
  );
  useUnsavedChanges(incomplete);

  return {
    incomplete,
    items,
    update(locale: Locale, list: Shown) {
      setTyped((now) => ({ ...now, [locale]: list }));
      const faq = list.filter(written).map(({ question, answer }) => ({ question, answer }));
      change({ content: { ...view.content, [locale]: { ...view.content[locale], faq } } });
    },
  };
}

function FaqEditor({
  items,
  onItemsChange: update,
}: {
  items: Shown;
  onItemsChange: (items: Shown) => void;
}) {
  const t = useTranslations('site.editor.texts.faq');
  const move = (from: number, to: number) => {
    const list = [...items];
    list.splice(to, 0, ...list.splice(from, 1));
    update(list);
  };

  return (
    <div className="grid gap-5">
      {items.map((item, i) => (
        <div key={item.key} className="grid gap-3 rounded-l border border-line-strong p-3">
          <TextField
            label={t('question', { n: i + 1 })}
            value={item.question}
            max={160}
            onValueChange={(question) =>
              update(items.map((entry, j) => (j === i ? { ...entry, question } : entry)))
            }
          />
          <TextField
            label={t('answer', { n: i + 1 })}
            value={item.answer}
            max={800}
            rows={3}
            onValueChange={(answer) =>
              update(items.map((entry, j) => (j === i ? { ...entry, answer } : entry)))
            }
          />
          <div className="flex items-center gap-1">
            {!written(item) && (item.question || item.answer) ? (
              <p className="mr-auto text-caption text-warn">{t('incomplete')}</p>
            ) : (
              <span className="mr-auto" />
            )}
            <IconButton
              icon={ArrowUp}
              label={t('up', { n: i + 1 })}
              disabled={i === 0}
              onClick={() => move(i, i - 1)}
            />
            <IconButton
              icon={ArrowDown}
              label={t('down', { n: i + 1 })}
              disabled={i === items.length - 1}
              onClick={() => move(i, i + 1)}
            />
            <IconButton
              icon={Trash2}
              label={t('remove', { n: i + 1 })}
              onClick={() => update(items.filter((_, j) => j !== i))}
            />
          </div>
        </div>
      ))}
      <Button
        icon={Plus}
        className="justify-self-start"
        disabled={items.length >= FAQ_LIMIT}
        onClick={() => {
          const key = Math.max(-1, ...items.map((item) => item.key)) + 1;
          update([...items, { question: '', answer: '', key }]);
        }}
      >
        {t('add')}
      </Button>
    </div>
  );
}

export function TextsPanel({
  draft,
  locale,
  t,
  st,
  faq,
}: PanelProps & { faq: ReturnType<typeof useFaqForm> }) {
  const words = useTranslations('site.editor.texts');
  const { view, change } = draft;
  const texts: InvitationTexts = view.content[locale] ?? {};

  const save = (patch: InvitationTexts) =>
    change({ content: { ...view.content, [locale]: { ...view.content[locale], ...patch } } });

  const field = (key: TextKey, placeholder?: string, rows?: number, hint?: string) => (
    <TextField
      key={`${locale}-${key}`}
      label={words(key)}
      value={texts[key] ?? ''}
      max={TEXT_LIMITS[key]}
      rows={rows}
      placeholder={placeholder}
      hint={hint}
      onValueChange={(value) => save({ [key]: value })}
    />
  );

  return (
    <div className="grid gap-8">
      <p className="text-small text-text-muted">{words('fallback')}</p>
      <Group title={words('groups.card')}>
        {field('intro', t('card.intro'), 2)}
        {field('greeting', t('card.salutation'))}
        {field('lead', t('lead'), 4)}
        {field('contactLine', undefined, 2, words('contactHint'))}
      </Group>
      <Group title={words('groups.story')}>
        {field('storyTitle', st('story.title'))}
        {field('story', undefined, 8)}
      </Group>
      <Group title={words('groups.day')}>
        {field('dressNote', undefined, 3)}
        {field('transfer', undefined, 4)}
        {field('lodging', undefined, 4)}
        {field('giftNote', st('gift.body'), 3)}
      </Group>
      <Group title={words('groups.faq')}>
        <FaqEditor
          key={locale}
          items={faq.items(locale)}
          onItemsChange={(items) => faq.update(locale, items)}
        />
      </Group>
      <Group title={words('groups.share')}>
        {field(
          'shareText',
          t('meta.description', { date: longDate(view.wedding.date, locale) }),
          3,
        )}
      </Group>
    </div>
  );
}
