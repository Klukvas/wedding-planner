'use client';

import type { TemplateKey } from '@wp/core/contracts/site';
import { useTranslations } from 'next-intl';
import { TemplatePreview } from '@/templates/preview';
import { getTemplate } from '@/templates/registry';
import { previewCard } from './preview-model';
import type { PanelProps } from './types';

export function TemplatePanel({ draft, locale, t }: PanelProps) {
  const words = useTranslations('site.editor.template');
  const names = useTranslations('invitation.templates');
  const { view, change } = draft;
  const card = previewCard(view, locale, t);

  const choose = (key: TemplateKey) => {
    // Colours and faces belong to a template, so a new one starts with its own.
    if (key !== view.templateKey) change({ templateKey: key, tokens: {} });
  };

  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{words('legend')}</legend>
      <p className="mb-4 text-small text-text-muted">{words('hint')}</p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(8.25rem,1fr))] gap-x-3 gap-y-5">
        {view.templates.map((key) => {
          const chosen = key === view.templateKey;
          return (
            <label key={key} className="group grid cursor-pointer content-start gap-2">
              <input
                type="radio"
                name="template"
                value={key}
                checked={chosen}
                onChange={() => choose(key)}
                aria-label={names(key)}
                aria-describedby={`template-${key}`}
                className="peer sr-only"
              />
              <span className="justify-self-center rounded-s p-1 shadow-[0_0_0_1px_var(--color-line)] transition-[box-shadow,translate] duration-(--duration-press) group-hover:shadow-[0_0_0_1px_var(--color-control)] peer-checked:shadow-[0_0_0_2px_var(--color-text)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-accent motion-safe:group-hover:-translate-y-0.5">
                <TemplatePreview
                  template={getTemplate(key)}
                  data={card}
                  width={120}
                  overrides={chosen ? view.tokens : undefined}
                  label={names(key)}
                />
              </span>
              <span className="text-center">
                <span className="block font-medium">{names(key)}</span>
                <span id={`template-${key}`} className="block text-caption text-text-muted">
                  {words(`about.${key}`)}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
