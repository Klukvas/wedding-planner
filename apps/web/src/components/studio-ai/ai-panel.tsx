'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AI_SLOTS,
  type AiGenerationDto,
  type AiSlot,
  type AiStateDto,
  type DesignProposal,
} from '@wp/core/contracts/ai';
import type { TemplateKey } from '@wp/core/contracts/site';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useSalesNotice } from '@/components/billing/sales-notice';
import { UpgradeLink } from '@/components/billing/plan-link';
import type { Patch } from '@/components/site/editor/merge';
import { previewCard } from '@/components/site/editor/preview-model';
import type { PanelProps } from '@/components/site/editor/types';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Textarea } from '@/components/ui/input';
import { RadioGroup } from '@/components/ui/radio-group';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { useErrorText } from '@/lib/query/use-error-text';
import { Picture } from '@/templates/picture';
import { TemplatePreview } from '@/templates/preview';
import { getTemplate } from '@/templates/registry';

/** A proposal shown on the live preview without saving anything. */
export interface Trial {
  id: string;
  title: string;
  templateKey: TemplateKey;
  proposal: DesignProposal;
}

const linksRefused = (error: unknown) =>
  error instanceof ApiError && JSON.stringify(error.details ?? '').includes('links_not_allowed');

export function AiPanel({
  weddingId,
  draft,
  locale,
  t,
  trial,
  onTrial,
  onApply,
  onUndo,
}: PanelProps & {
  trial: Trial | null;
  onTrial: (trial: Trial | null) => void;
  /** Saves the proposal; the editor keeps what it replaced, to give it back. */
  onApply: (patch: Patch) => void;
  /** Set while an applied proposal can still be taken back. */
  onUndo: (() => void) | null;
}) {
  const words = useTranslations('ai');
  const notice = useSalesNotice();
  const toast = useToast();
  const errorText = useErrorText();
  const client = useQueryClient();
  const { view, change, flush } = draft;
  const template = getTemplate(view.templateKey);
  const imageSlots = AI_SLOTS.filter((slot) => template.slots.includes(slot));
  const [mood, setMood] = useState('');
  const [idea, setIdea] = useState('');
  const [slot, setSlot] = useState<AiSlot | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const chosenSlot = slot && imageSlots.includes(slot) ? slot : (imageSlots[0] ?? null);
  const key = ['ai', weddingId] as const;

  const state = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api<AiStateDto>(`/weddings/${weddingId}/ai`, { signal }),
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data?.generations.some((g) => g.status === 'running') ? 900 : false,
  });

  const start = useMutation({
    meta: { silent: true },
    mutationFn: async (request: { path: 'design' | 'image'; body: object }) => {
      await flush();
      return api<AiGenerationDto>(`/weddings/${weddingId}/ai/${request.path}`, {
        method: 'POST',
        body: request.body,
      });
    },
    onSuccess: (generation) => {
      if (generation.cached) toast({ id: 'ai-cached', message: words('cached') });
      setDismissed((ids) => new Set([...ids].filter((id) => !id.startsWith(generation.id))));
      return client.invalidateQueries({ queryKey: key });
    },
  });

  if (state.isPending) {
    return (
      <p className="flex items-center gap-2 text-text-muted" role="status">
        <Spinner /> {words('stage.waiting')}
      </p>
    );
  }
  if (!state.data) return <InlineError>{errorText(state.error)}</InlineError>;

  const { quota, budgetExhausted, stub, generations } = state.data;
  const spent = quota.remaining === 0;
  const blocked = spent || budgetExhausted;
  const running = generations.find((g) => g.status === 'running');
  // A newer attempt that failed or is still running does not take away what is already there.
  const attempts = (kind: AiGenerationDto['kind']) => generations.filter((g) => g.kind === kind);
  const failed = (kind: AiGenerationDto['kind']) =>
    attempts(kind)[0]?.status === 'failed' && !start.data?.cached;
  const design = attempts('design').find((g) => g.status === 'done');
  const image = attempts('image').find((g) => g.status === 'done');
  const failure = start.error
    ? linksRefused(start.error)
      ? words('links')
      : notice && start.error instanceof ApiError && start.error.code === 'plan_limit_reached'
        ? words('exhausted')
        : errorText(start.error)
    : null;

  const proposalId = (generation: AiGenerationDto, i: number) => `${generation.id}:${i}`;
  const proposals = (design?.proposals ?? [])
    .map((proposal, i) => ({ proposal, id: proposalId(design!, i) }))
    .filter((entry) => !dismissed.has(entry.id));

  const apply = (proposal: DesignProposal, generation: AiGenerationDto) => {
    const language = generation.request.locale ?? locale;
    const { templateKey } = generation.request;
    onTrial(null);
    onApply({
      ...(templateKey === view.templateKey ? null : { templateKey }),
      tokens: { ...proposal.tokens, fontPair: proposal.fontPair },
      content: {
        ...view.content,
        [language]: { ...view.content[language], intro: proposal.intro, lead: proposal.lead },
      },
    });
    toast({ id: 'ai-applied', message: words('proposals.applied') });
  };

  const paint = async (generation: AiGenerationDto) => {
    change({ slots: { [generation.request.slot!]: generation.image!.id } });
    try {
      await flush();
      toast({ id: 'ai-painted', message: words('image.applied') });
    } catch (error) {
      const message = errorText(error);
      toast({ id: message, tone: 'error', message });
    }
  };

  return (
    <div className="grid gap-7">
      <div className="grid gap-2">
        <h2 className="font-display text-display-s">{words('title')}</h2>
        <p className="text-small text-text-muted">{words('intro')}</p>
        <p className="text-small tabular-nums">
          {quota.limit === null
            ? words('unlimited')
            : words('quota', { remaining: quota.remaining ?? 0, limit: quota.limit })}
        </p>
        {stub.texts || stub.images ? <Notice tone="warn">{words('stub')}</Notice> : null}
        {budgetExhausted ? <Notice tone="warn">{words('budget')}</Notice> : null}
        {spent && !budgetExhausted ? (
          <Notice tone="warn" action={<UpgradeLink from="invitation" />}>
            {words('exhausted')}
          </Notice>
        ) : null}
      </div>

      {failure ? <InlineError>{failure}</InlineError> : null}
      <p role="status" className={running ? 'flex items-center gap-2 text-small' : 'sr-only'}>
        {running ? (
          <>
            <Spinner /> {words(`stage.${running.stage}`)}
          </>
        ) : null}
      </p>

      <form
        className="grid gap-3"
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          if (mood.trim().length < 3) return;
          start.mutate({
            path: 'design',
            body: { mood: mood.trim(), locale, templateKey: view.templateKey },
          });
        }}
      >
        <Field label={words('mood.label')} hint={words('mood.hint')}>
          <Textarea
            rows={3}
            maxLength={500}
            minLength={3}
            required
            value={mood}
            placeholder={words('mood.placeholder')}
            onChange={(event) => setMood(event.target.value)}
          />
        </Field>
        <Button
          type="submit"
          variant="primary"
          className="justify-self-start"
          disabled={blocked || Boolean(running)}
          loading={start.isPending && start.variables?.path === 'design'}
        >
          {words('mood.submit')}
        </Button>
      </form>

      {failed('design') ? <InlineError>{words('failed')}</InlineError> : null}

      {onUndo ? (
        <Notice
          action={
            <Button size="xs" onClick={onUndo}>
              {words('proposals.undo')}
            </Button>
          }
        >
          {words('proposals.applied')}
        </Notice>
      ) : null}

      {design && proposals.length ? (
        <section className="grid gap-3">
          <h3 className="font-medium">{words('proposals.title')}</h3>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-4">
            {proposals.map(({ proposal, id }) => {
              const card = previewCard(view, design.request.locale ?? locale, t);
              return (
                <li key={id} className="grid content-start gap-2">
                  <div className="justify-self-center shadow-[0_0_0_1px_var(--color-line-strong)]">
                    <TemplatePreview
                      template={getTemplate(design.request.templateKey)}
                      data={{ ...card, intro: proposal.intro }}
                      width={160}
                      overrides={{ ...proposal.tokens, fontPair: proposal.fontPair }}
                      label={proposal.title}
                    />
                  </div>
                  <p className="text-center font-medium">{proposal.title}</p>
                  <Button
                    size="sm"
                    block
                    aria-pressed={trial?.id === id}
                    onClick={() =>
                      onTrial(
                        trial?.id === id
                          ? null
                          : {
                              id,
                              title: proposal.title,
                              templateKey: design.request.templateKey,
                              proposal,
                            },
                      )
                    }
                  >
                    {trial?.id === id ? words('proposals.stop') : words('proposals.try')}
                  </Button>
                  <Button size="sm" block variant="primary" onClick={() => apply(proposal, design)}>
                    {words('proposals.apply')}
                  </Button>
                  <Button
                    size="sm"
                    block
                    variant="quiet"
                    onClick={() => {
                      if (trial?.id === id) onTrial(null);
                      setDismissed((ids) => new Set(ids).add(id));
                    }}
                  >
                    {words('proposals.discard')}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className="grid gap-3 border-t border-line-strong pt-5">
        <h2 className="font-display text-display-s">{words('image.title')}</h2>
        {chosenSlot === null ? (
          <p className="text-small text-text-muted">{words('image.none')}</p>
        ) : (
          <form
            className="grid gap-3"
            method="post"
            onSubmit={(event) => {
              event.preventDefault();
              if (idea.trim().length < 3) return;
              start.mutate({
                path: 'image',
                body: { idea: idea.trim(), slot: chosenSlot, templateKey: view.templateKey },
              });
            }}
          >
            <RadioGroup
              legend={words('image.slot')}
              appearance="cards"
              value={chosenSlot}
              onValueChange={setSlot}
              options={imageSlots.map((value) => ({
                value,
                label: words(`image.slots.${value}`),
              }))}
            />
            <Field label={words('image.idea')} hint={words('image.ideaHint')}>
              <Textarea
                rows={2}
                maxLength={200}
                minLength={3}
                required
                value={idea}
                onChange={(event) => setIdea(event.target.value)}
              />
            </Field>
            <Button
              type="submit"
              className="justify-self-start"
              disabled={blocked || Boolean(running)}
              loading={start.isPending && start.variables?.path === 'image'}
            >
              {words('image.submit')}
            </Button>
          </form>
        )}
        {failed('image') ? <InlineError>{words('failed')}</InlineError> : null}
        {image?.image && !dismissed.has(`${image.id}:image`) && image.request.slot ? (
          <div className="grid justify-items-start gap-2">
            <Picture
              image={image.image}
              sizes="240px"
              alt={words('image.alt', { idea: image.request.text })}
              className="block w-60 overflow-hidden rounded-m border border-line-strong [&_img]:h-auto [&_img]:w-full"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="primary"
                disabled={view.media.slots[image.request.slot]?.id === image.image.id}
                onClick={() => void paint(image)}
              >
                {words('image.apply')}
              </Button>
              <Button
                size="sm"
                variant="quiet"
                onClick={() => setDismissed((ids) => new Set(ids).add(`${image.id}:image`))}
              >
                {words('proposals.discard')}
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
