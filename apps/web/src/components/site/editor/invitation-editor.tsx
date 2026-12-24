'use client';

import type { Locale } from '@wp/config/locales';
import type { SiteEditorDto, TemplateKey } from '@wp/core/contracts/site';
import { Eye, Globe, Mail } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AiPanel, type Trial } from '@/components/studio-ai/ai-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/inline-error';
import { PageHeader } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { LOCALE_NAMES } from '@/lib/locales';
import { useErrorText } from '@/lib/query/use-error-text';
import { DevicePreview, translators, type Device, type PreviewMessages } from './device-preview';
import { GiftPanel, useGiftForm } from './gift-panel';
import { undoPatch, type Area, type DraftState, type Patch } from './merge';
import { PhotosPanel } from './photos-panel';
import { offerAfter, offerStands, type Offer } from './restore-offer';
import { SectionsPanel, useAlbumForm } from './sections-panel';
import { StylePanel } from './style-panel';
import { TemplatePanel } from './template-panel';
import { TextsPanel, useFaqForm } from './texts-panel';
import { useSiteDraft } from './use-site-draft';

const TABS = ['template', 'style', 'texts', 'photos', 'sections', 'gift', 'ai'] as const;

/** The editor state with a proposal that is only being tried on. */
function tryOn(view: SiteEditorDto, trial: Trial, locale: Locale): SiteEditorDto {
  const { tokens, fontPair, intro, lead } = trial.proposal;
  return {
    ...view,
    templateKey: trial.templateKey,
    tokens: { ...tokens, fontPair },
    content: { ...view.content, [locale]: { ...view.content[locale], intro, lead } },
  };
}

export function InvitationEditor({
  weddingId,
  initial,
  canWrite,
  aiEnabled,
  uiLocale,
  messages,
  brandName,
}: {
  weddingId: string;
  initial: SiteEditorDto;
  canWrite: boolean;
  aiEnabled: boolean;
  uiLocale: Locale;
  messages: PreviewMessages;
  brandName: string;
}) {
  const t = useTranslations('site.editor');
  const common = useTranslations('common');
  const ai = useTranslations('ai.proposals');
  const router = useRouter();
  const toast = useToast();
  const errorText = useErrorText();
  const draft = useSiteDraft(weddingId, initial);
  const { view, status } = draft;
  const gift = useGiftForm(draft);
  const faq = useFaqForm(draft);
  const album = useAlbumForm(draft);
  const [applied, setApplied] = useState<{ before: DraftState; patch: Patch } | null>(null);
  const [locale, setLocale] = useState<Locale>(() =>
    initial.wedding.locales.includes(uiLocale) ? uiLocale : initial.wedding.defaultLocale,
  );
  const [tab, setTab] = useState<string>('template');
  const [device, setDevice] = useState<Device>('phone');
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [envelope, setEnvelope] = useState(0);
  const [trial, setTrial] = useState<Trial | null>(null);
  const [busy, setBusy] = useState(false);
  const words = useMemo(() => translators(messages, locale), [messages, locale]);
  const published = view.publishedAt !== null;
  const panel = { weddingId, draft, locale, ...words };
  const tabs = TABS.filter((tab) => tab !== 'ai' || (aiEnabled && canWrite));
  const shown = trial ? tryOn(view, trial, locale) : view;
  const places = (areas: readonly Area[]) => areas.map((area) => t(`tabs.${area}`)).join(', ');
  /** Typed, but not something that can be sent yet. */
  const unfinished =
    gift.invalid.size > 0
      ? 'gift.notSaved'
      : faq.incomplete
        ? 'faqNotSaved'
        : album.invalid && 'sections.albumNotSaved';

  const attempt = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      return true;
    } catch (error) {
      const message = errorText(error);
      toast({ id: message, tone: 'error', message });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const publish = async (next: boolean) => {
    const done = await attempt(() =>
      draft.run(() =>
        api<SiteEditorDto>(`/weddings/${weddingId}/site/publication`, {
          method: 'PUT',
          body: { published: next },
        }),
      ),
    );
    if (done)
      toast({ id: 'publication', message: t(next ? 'publishedToast' : 'unpublishedToast') });
    else throw new Error('publication failed');
  };

  const applyProposal = (patch: Patch) => {
    setApplied({ before: draft.state, patch });
    draft.change(patch);
  };
  const undoProposal = () => {
    if (!applied) return;
    draft.change(undoPatch(draft.state, applied.before, applied.patch));
    setApplied(null);
    toast({ id: 'ai-applied', message: ai('undone') });
  };

  // What a change of template took away stays on offer until it is used, closed or out of date.
  const [offer, setOffer] = useState<Offer | null>(null);
  if (offer && !offerStands(offer, draft.state)) setOffer(null);
  /** Colours and faces belong to a template, so a new one starts with its own, and says so. */
  const chooseTemplate = (templateKey: TemplateKey) => {
    const next = offerAfter(offer, draft.state, templateKey);
    draft.change({ templateKey, tokens: {} });
    setOffer(next);
  };
  const shelf = useRef<HTMLDivElement>(null);
  /** The notice takes the focus with it: it goes back to the chosen template, or to the tab. */
  const closeOffer = () => {
    flushSync(() => setOffer(null));
    const at = (selector: string) => shelf.current?.querySelector<HTMLElement>(selector);
    (at('input[name=template]:checked') ?? at('[role=tab][aria-selected=true]'))?.focus();
  };
  const restore = ({ before, templateKey }: Offer) => {
    flushSync(() => draft.change(undoPatch(draft.state, before, { templateKey, tokens: {} })));
    closeOffer();
  };
  // The shelf may be scrolled past the message: bring it into view when it first appears.
  const show = useCallback((element: HTMLDivElement | null) => {
    element?.scrollIntoView({ block: 'nearest' });
  }, []);

  const openAsGuest = () =>
    void attempt(async () => {
      await draft.flush();
      router.push(`/app/w/${weddingId}/invitation/preview?lang=${locale}`);
    });

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <>
            <Badge tone={published ? 'ok' : 'neutral'}>
              {t(published ? 'published' : 'draft')}
            </Badge>
            <Button icon={Eye} onClick={openAsGuest} loading={busy}>
              {t('previewAsGuest')}
            </Button>
            {!canWrite ? null : published ? (
              <ConfirmDialog
                trigger={<Button variant="quiet">{t('unpublish')}</Button>}
                title={t('unpublishTitle')}
                description={t('unpublishBody')}
                confirmLabel={t('unpublish')}
                tone="primary"
                onConfirm={() => publish(false)}
              />
            ) : (
              <Button
                variant="primary"
                icon={Globe}
                onClick={() => void publish(true).catch(() => undefined)}
              >
                {t('publish')}
              </Button>
            )}
          </>
        }
      />

      {canWrite ? null : <Notice className="mb-4">{t('readOnly')}</Notice>}
      {draft.merged ? (
        <Notice
          tone="warn"
          role="status"
          className="mb-4"
          action={
            <Button size="xs" onClick={draft.dismiss}>
              {common('close')}
            </Button>
          }
        >
          {draft.conflicts.length ? (
            <p>{t('mergedConflicts', { places: places(draft.conflicts) })}</p>
          ) : null}
          {draft.dropped.length ? (
            <p>{t('mergedDropped', { places: places(draft.dropped) })}</p>
          ) : null}
          {draft.conflicts.length || draft.dropped.length ? null : t('merged')}
        </Notice>
      ) : null}

      <div className="mb-4 flex min-h-11 flex-wrap items-center justify-between gap-3">
        <Segmented
          label={t('viewLabel')}
          className="lg:hidden"
          value={mode}
          onValueChange={setMode}
          options={[
            { value: 'edit', label: t('view.edit') },
            { value: 'preview', label: t('view.preview') },
          ]}
        />
        <p role="status" className="ml-auto flex items-center gap-2 text-small text-text-muted">
          {status === 'error' ? (
            <>
              <span className="text-danger">
                {common('notSaved')}. {errorText(draft.error)}
              </span>
              <Button size="sm" onClick={() => void draft.retry().catch(() => undefined)}>
                {common('retry')}
              </Button>
            </>
          ) : unfinished && status === 'saved' ? (
            <span className="text-danger">{t(unfinished)}</span>
          ) : (
            common(status === 'dirty' ? 'unsaved' : status)
          )}
        </p>
      </div>

      <div className="lg:grid lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)] lg:items-start lg:gap-8">
        <div ref={shelf} className={cx('min-w-0', mode === 'preview' && 'max-lg:hidden')}>
          {offer ? (
            <Notice
              ref={show}
              role="status"
              className="mb-4 scroll-mt-4"
              action={
                <span className="flex flex-wrap gap-2">
                  <Button size="xs" onClick={() => restore(offer)}>
                    {t('template.restore')}
                  </Button>
                  <Button size="xs" variant="quiet" onClick={closeOffer}>
                    {common('close')}
                  </Button>
                </span>
              }
            >
              {t('template.styleReset')}
            </Notice>
          ) : null}
          <Tabs value={tab} onValueChange={setTab}>
            {/* Seven words do not fit one row in any language, so the row wraps. */}
            <TabList aria-label={t('tabsLabel')} className="flex-wrap gap-x-4! gap-y-0">
              {tabs.map((value) => (
                <Tab
                  key={value}
                  value={value}
                  onMouseDown={(event) => {
                    if (event.button !== 0 || event.ctrlKey) return;
                    // The tab's own handler focuses from script, which draws the keyboard ring.
                    event.preventDefault();
                    event.currentTarget.focus({ focusVisible: false } as FocusOptions);
                    setTab(value);
                  }}
                >
                  {t(`tabs.${value}`)}
                </Tab>
              ))}
            </TabList>
            {tab === 'texts' && view.wedding.locales.length > 1 ? (
              <Segmented
                label={t('texts.language')}
                className="mt-4"
                value={locale}
                onValueChange={setLocale}
                options={view.wedding.locales.map((value) => ({
                  value,
                  label: <span lang={value}>{LOCALE_NAMES[value].name}</span>,
                }))}
              />
            ) : null}
            {tabs.map((tab) => (
              <TabPanel key={tab} value={tab} className="pt-4">
                <fieldset disabled={!canWrite} className="min-w-0">
                  {tab === 'template' ? (
                    <TemplatePanel {...panel} onChoose={chooseTemplate} />
                  ) : null}
                  {tab === 'style' ? <StylePanel {...panel} /> : null}
                  {tab === 'texts' ? <TextsPanel {...panel} faq={faq} /> : null}
                  {tab === 'photos' ? <PhotosPanel {...panel} /> : null}
                  {tab === 'sections' ? <SectionsPanel {...panel} album={album} /> : null}
                  {tab === 'gift' ? <GiftPanel {...panel} form={gift} /> : null}
                  {tab === 'ai' ? (
                    <AiPanel
                      {...panel}
                      trial={trial}
                      onTrial={setTrial}
                      onApply={applyProposal}
                      onUndo={applied ? undoProposal : null}
                    />
                  ) : null}
                </fieldset>
              </TabPanel>
            ))}
          </Tabs>
        </div>

        <div
          className={cx(
            'flex min-w-0 flex-col gap-3 lg:sticky lg:top-4 lg:h-[calc(100dvh-2rem)]',
            'max-lg:h-[calc(100dvh-15rem)] max-lg:min-h-120',
            mode === 'edit' && 'max-lg:hidden',
          )}
        >
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Segmented
              label={t('preview.device')}
              className="max-md:hidden"
              value={device}
              onValueChange={setDevice}
              options={[
                { value: 'phone', label: t('preview.phone') },
                { value: 'desktop', label: t('preview.desktop') },
              ]}
            />
            {view.wedding.locales.length > 1 ? (
              <Segmented
                label={t('preview.language')}
                value={locale}
                onValueChange={setLocale}
                options={view.wedding.locales.map((value) => ({
                  value,
                  label: <span lang={value}>{LOCALE_NAMES[value].short}</span>,
                }))}
              />
            ) : null}
            {view.envelopeEnabled ? (
              <Button size="sm" icon={Mail} onClick={() => setEnvelope((n) => n + 1)}>
                {t('preview.envelope')}
              </Button>
            ) : null}
          </div>
          {trial ? (
            <Notice
              role="status"
              action={
                <Button size="xs" onClick={() => setTrial(null)}>
                  {ai('stop')}
                </Button>
              }
            >
              {ai('trying', { title: trial.title })}
            </Notice>
          ) : published ? null : (
            <p className="text-center text-caption text-text-muted">{t('preview.unpublished')}</p>
          )}
          <div className="min-h-0 flex-1">
            <DevicePreview
              view={shown}
              locale={locale}
              device={device}
              messages={messages}
              brandName={brandName}
              envelope={envelope}
              onEnvelopeGone={() => setEnvelope(0)}
              label={t('preview.label')}
            />
          </div>
        </div>
      </div>
    </>
  );
}
