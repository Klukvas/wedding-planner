'use client';

import type { Locale } from '@wp/config/locales';
import {
  DIETARY_KINDS,
  EVENT_KINDS_REQUIRED,
  EXPORT_KINDS,
  type CreateExportInput,
  type ExportDto,
  type ExportListDto,
  type PrintKind,
} from '@wp/core/contracts/print';
import type { FinderSettingsDto } from '@wp/core/contracts/finder';
import type { ThemeOverrides } from '@wp/core/contracts/site';
import {
  planBox,
  planLayout,
  printTheme,
  tableLabelProblems,
  type PaperSize,
} from '@wp/core/print';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { UpgradeLink } from '@/components/billing/plan-link';
import { Button, TextLink } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { PageHeader, SectionHeading } from '@/components/ui/page-header';
import { RadioGroup } from '@/components/ui/radio-group';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';
import { ExportList } from './export-list';
import { planSize, Preview } from './preview';
import type { PrintEvent } from './preview-data';

const LANGUAGE_NAMES: Record<Locale, string> = { uk: 'Українська', pl: 'Polski', en: 'English' };
const ALL_EVENTS = 'all';

export interface PrintScreenProps {
  weddingId: string;
  couple: [string, string];
  weddingDate: string;
  defaultLocale: Locale;
  locales: Locale[];
  events: PrintEvent[];
  seatingAccess: boolean;
  /** null when the invitation is not open to this person. */
  theme: {
    template: string;
    name: string;
    tokens: ThemeOverrides;
    editHref: string | null;
  } | null;
  /** From the finder settings: what would send a guest to the wrong table. */
  tableWarnings: FinderSettingsDto['tableWarnings'];
  /** null when the settings are not open to this person. */
  finder: { enabled: boolean; canChange: boolean } | null;
  dietaryAllowed: boolean;
  timelineAllowed: boolean;
  canDelete: boolean;
  seatingHref: string | null;
  initialList: ExportListDto;
}

const running = (list: ExportListDto | undefined) =>
  list?.exports.some((e) => e.status === 'queued' || e.status === 'running') ?? false;

export function PrintScreen(props: PrintScreenProps) {
  const { weddingId, events, theme, finder } = props;
  const t = useTranslations('print');
  const tc = useTranslations('common');
  const locale = useLocale() as Locale;
  const errorText = useErrorText();
  const toast = useToast();
  const client = useQueryClient();
  const queryKey = ['exports', weddingId];

  const list = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<ExportListDto>(`/weddings/${weddingId}/exports`, { signal }),
    initialData: props.initialList,
    // Follows a file being made; otherwise only renews the signed links before they lapse.
    refetchInterval: (query) => (running(query.state.data) ? 1500 : 5 * 60_000),
  });
  const { pdfIncluded } = list.data;

  const [kind, setKind] = useState<PrintKind>(pdfIncluded ? 'print_package' : 'kitchen_csv');
  const [eventId, setEventId] = useState(
    () =>
      (events.find((e) => e.floor) ?? events.find((e) => e.kind === 'banquet') ?? events[0])?.id ??
      '',
  );
  const [everyEvent, setEveryEvent] = useState(false);
  const [documentLocale, setDocumentLocale] = useState<Locale>(props.defaultLocale);
  const [paper, setPaper] = useState<PaperSize>('a3');
  const [names, setNames] = useState(true);
  const [dietary, setDietary] = useState(false);
  const [allergyNames, setAllergyNames] = useState(false);
  const [finderOn, setFinderOn] = useState(finder?.enabled ?? false);

  const needsEvent = EVENT_KINDS_REQUIRED.includes(kind);
  const event = events.find((e) => e.id === eventId) ?? null;
  const chosenAll = !needsEvent && everyEvent;
  const usesPlan = kind === 'floor_plan' || kind === 'print_package';
  const usesNames = usesPlan || kind === 'table_cards';
  const usesDietary = props.dietaryAllowed && DIETARY_KINDS.includes(kind);
  const usesQr = kind === 'table_cards' || kind === 'print_package';
  const locked = !pdfIncluded && kind !== 'kitchen_csv';
  // Without access to the seating the server alone knows whether there is a hall.
  const noHall = needsEvent && props.seatingAccess && event !== null && !event.floor;
  // With the QR code on, guests of every event search by these numbers.
  const searched = usesQr && finderOn;
  const tableProblems =
    kind === 'timeline'
      ? []
      : (chosenAll || searched ? events : event ? [event] : []).flatMap((e) => {
          // Without access to the seating, only the finder's own warnings are known.
          const found = e.floor
            ? tableLabelProblems(e.floor.elements)
            : props.tableWarnings.find((w) => w.eventId === e.id);
          return found && (found.duplicates.length || found.unlabelled)
            ? [{ ...found, event: e }]
            : [];
        });
  const slug = list.data.finderSlug;

  // The mutation's own state reaches the button a render later than a second click does.
  const sending = useRef(false);
  const create = useMutation({
    // Offline, fail and say so: a paused save only spins.
    networkMode: 'always',
    mutationFn: (input: CreateExportInput) =>
      api<ExportDto>(`/weddings/${weddingId}/exports`, { method: 'POST', body: input }),
    meta: { silent: true },
    onSettled: () => {
      sending.current = false;
    },
    onSuccess: (made) => {
      client.setQueryData<ExportListDto>(queryKey, (old) =>
        // The server answers a repeated request with the export it is already making.
        old ? { ...old, exports: [made, ...old.exports.filter((e) => e.id !== made.id)] } : old,
      );
      toast({ id: 'export-started', message: t('started') });
      return client.invalidateQueries({ queryKey });
    },
  });

  const start = (input: CreateExportInput, clicks = 1) => {
    // The second half of a double click arrives after a quick file is already made.
    if (sending.current || clicks > 1) return;
    sending.current = true;
    create.mutate(input);
  };

  const remove = useMutation({
    networkMode: 'always',
    mutationFn: (item: ExportDto) =>
      api(`/weddings/${weddingId}/exports/${item.id}`, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });

  const toggleFinder = useMutation({
    networkMode: 'always',
    mutationFn: (finderEnabled: boolean) =>
      api(`/weddings/${weddingId}/settings`, { method: 'PATCH', body: { finderEnabled } }),
    onMutate: setFinderOn,
    // The address of the search page comes with the list of files.
    onSuccess: () => client.invalidateQueries({ queryKey }),
    onError: (_error, value) => setFinderOn(!value),
  });

  const input = (of: PrintKind, forEvent: string | null, language: Locale): CreateExportInput => {
    const notes = props.dietaryAllowed && DIETARY_KINDS.includes(of) && dietary;
    return {
      kind: of,
      eventId: forEvent ?? undefined,
      locale: language,
      paper,
      names: (of === 'floor_plan' || of === 'print_package' || of === 'table_cards') && names,
      dietary: notes,
      allergyNames: notes && allergyNames,
    };
  };

  /** The same document with the options it was made with. */
  const again = (item: ExportDto): CreateExportInput => ({
    kind: item.kind as PrintKind,
    eventId: item.eventId ?? undefined,
    locale: item.locale,
    paper: item.paper,
    names: item.names,
    dietary: item.containsSensitive,
    allergyNames: item.allergyNames,
  });

  const choose = (next: PrintKind) => {
    create.reset();
    setKind(next);
  };

  const kinds = EXPORT_KINDS.filter((k) => k !== 'timeline' || props.timelineAllowed);
  const printed = printTheme(theme?.template ?? 'olive', theme?.tokens);
  const layout =
    usesPlan && event?.floor ? planLayout(planBox(planSize(event.floor)), paper) : null;
  const failure = create.error;
  const serverNoHall =
    failure instanceof ApiError &&
    (failure.details as { reason?: string } | undefined)?.reason === 'no_floor_plan';
  const seatingLink = props.seatingHref ? (
    <TextLink href={props.seatingHref}>{t('openSeating')}</TextLink>
  ) : null;

  return (
    <div className="grid grid-cols-1 gap-10">
      <PageHeader title={t('title')} description={t('description')} className="mb-0" />

      {list.isError ? (
        <Notice
          tone="warn"
          action={
            <Button size="sm" onClick={() => void list.refetch()}>
              {tc('retry')}
            </Button>
          }
        >
          {t('stale')}
        </Notice>
      ) : null}

      <div className="grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="grid grid-cols-1 content-start gap-6">
          <RadioGroup
            legend={t('chooseTitle')}
            appearance="cards"
            className="[&>div]:max-md:grid-cols-1"
            options={kinds.map((k) => ({
              value: k,
              label: (
                <>
                  {t(`kind.${k}`)}
                  {!pdfIncluded && k !== 'kitchen_csv' ? (
                    <Lock size={14} aria-hidden="true" className="ml-1.5 inline text-text-muted" />
                  ) : null}
                </>
              ),
              hint: t(`kindHint.${k}`),
            }))}
            value={kind}
            onValueChange={choose}
          />

          {events.length === 0 ? (
            <Notice tone="warn">{t('noEvents')}</Notice>
          ) : (
            <section aria-labelledby="print-options" className="grid grid-cols-1 gap-4">
              <SectionHeading id="print-options" title={t('optionsTitle')} className="mb-0" />
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label={t('event')} className="grid-cols-1">
                  <Select
                    value={chosenAll ? ALL_EVENTS : eventId}
                    onValueChange={(value) => {
                      create.reset();
                      setEveryEvent(value === ALL_EVENTS);
                      if (value !== ALL_EVENTS) setEventId(value);
                    }}
                    options={[
                      ...(needsEvent ? [] : [{ value: ALL_EVENTS, label: t('allEvents') }]),
                      ...events.map((e) => ({ value: e.id, label: `${e.name}, ${e.date}` })),
                    ]}
                  />
                </Field>
                <Field label={t('language')} className="grid-cols-1">
                  <Select
                    value={documentLocale}
                    onValueChange={(value) => setDocumentLocale(value as Locale)}
                    options={props.locales.map((l) => ({ value: l, label: LANGUAGE_NAMES[l] }))}
                  />
                </Field>
              </div>

              {usesPlan ? (
                <div className="grid gap-1.5">
                  <span className="text-small text-text-secondary">{t('paper')}</span>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <Segmented
                      label={t('paper')}
                      className="[&>label]:max-md:min-h-11 [&>label]:max-md:min-w-14"
                      value={paper}
                      onValueChange={(value) => setPaper(value as PaperSize)}
                      options={[
                        { value: 'a3', label: 'A3' },
                        { value: 'a4', label: 'A4' },
                      ]}
                    />
                    {layout ? (
                      <span className="text-small tabular-nums">
                        {t('scale', { scale: layout.scale, pages: layout.tiles.length })}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-caption text-text-muted">
                    {layout ? t('scaleHint') : t('paperHint')}
                  </p>
                </div>
              ) : null}

              <div className="grid gap-0.5">
                {usesNames ? (
                  <Checkbox
                    label={t('names')}
                    hint={kind === 'table_cards' ? t('namesCardsHint') : t('namesPlanHint')}
                    checked={names}
                    onChange={(e) => setNames(e.target.checked)}
                  />
                ) : null}
                {usesDietary ? (
                  <>
                    <Checkbox
                      label={t('dietary')}
                      hint={t('dietaryHint')}
                      checked={dietary}
                      onChange={(e) => setDietary(e.target.checked)}
                    />
                    {dietary ? (
                      <Checkbox
                        label={t('allergyNames')}
                        checked={allergyNames}
                        onChange={(e) => setAllergyNames(e.target.checked)}
                        className="ml-7"
                      />
                    ) : null}
                  </>
                ) : null}
                {usesQr && finder ? (
                  finder.canChange ? (
                    <Switch
                      label={t('qr')}
                      hint={t('qrHint')}
                      checked={finderOn}
                      disabled={toggleFinder.isPending}
                      onChange={(e) => toggleFinder.mutate(e.target.checked)}
                    />
                  ) : (
                    <p className="py-2 text-small text-text-muted">
                      {finderOn ? t('qrOn') : t('qrOff')}
                    </p>
                  )
                ) : null}
                {searched && slug ? (
                  <TextLink href={`/find/${slug}`} target="_blank" className="justify-self-start">
                    {t('qrOpen')}
                  </TextLink>
                ) : null}
              </div>

              {theme && kind !== 'kitchen_csv' ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-small">
                  <span className="text-text-secondary">{t('theme')}</span>
                  <span className="flex gap-1" aria-hidden="true">
                    {[printed.ink, printed.accent, printed.rule].map((color, i) => (
                      <span
                        key={i}
                        className="size-4 rounded-full border border-line-strong"
                        style={{ background: color }}
                      />
                    ))}
                  </span>
                  <span>{t('themeFrom', { name: theme.name })}</span>
                  {theme.editHref ? (
                    <TextLink href={theme.editHref}>{t('themeLink')}</TextLink>
                  ) : null}
                </div>
              ) : null}

              {tableProblems.length > 0 ? (
                <Notice tone="warn" action={seatingLink}>
                  {tableProblems.map((problem) => (
                    <p key={problem.event.id}>
                      {chosenAll ? `${problem.event.name}. ` : null}
                      {problem.duplicates.length
                        ? `${t('labels.duplicate', { labels: problem.duplicates.join(', ') })} `
                        : null}
                      {problem.unlabelled
                        ? t('labels.unlabelled', { count: problem.unlabelled })
                        : null}
                    </p>
                  ))}
                </Notice>
              ) : null}
              {noHall || serverNoHall ? (
                <Notice tone="warn" action={seatingLink}>
                  {t('noFloorPlan')}
                </Notice>
              ) : failure ? (
                <InlineError>{errorText(failure)}</InlineError>
              ) : null}
              {locked ? <Notice action={<UpgradeLink from="print" />}>{t('locked')}</Notice> : null}

              <Button
                variant="primary"
                size="lg"
                className="max-md:w-full md:justify-self-start"
                disabled={locked || noHall}
                loading={create.isPending}
                onClick={(e) =>
                  start(input(kind, chosenAll ? null : eventId, documentLocale), e.detail)
                }
              >
                {kind === 'kitchen_csv' ? t('createCsv') : t('create')}
              </Button>
            </section>
          )}
        </div>

        <section aria-labelledby="print-preview" className="min-w-0">
          <SectionHeading id="print-preview" title={t('previewTitle')} />
          <Preview
            kind={kind}
            event={event}
            couple={props.couple}
            date={props.weddingDate}
            locale={locale}
            theme={printed}
            paper={paper}
            names={names}
            qr={usesQr && finderOn}
          />
        </section>
      </div>

      <section aria-labelledby="print-files">
        <SectionHeading id="print-files" title={t('filesTitle')} />
        {list.data.exports.length === 0 ? (
          <p className="text-text-muted">{t('filesEmpty')}</p>
        ) : (
          <ExportList
            exports={list.data.exports}
            eventNames={new Map(events.map((e) => [e.id, e.name]))}
            canDelete={props.canDelete}
            locked={!pdfIncluded}
            dietaryAllowed={props.dietaryAllowed}
            onRetry={(item, clicks) => start(again(item), clicks)}
            onRemove={(item) => remove.mutateAsync(item)}
            onGone={() => void client.invalidateQueries({ queryKey })}
          />
        )}
      </section>
    </div>
  );
}
