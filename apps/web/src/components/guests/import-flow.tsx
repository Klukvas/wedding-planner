'use client';

import { useMutation } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type {
  ImportCommitInput,
  ImportPreviewDto,
  ImportPreviewInput,
  ImportResultDto,
} from '@wp/core/contracts/guests';
import { IMPORT_FIELDS, type ImportField } from '@wp/core/guests/import-table';
import { ArrowLeft, FileUp } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Badge, Tag } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cx } from '@/components/ui/cx';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Textarea } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { LOCALE_NAMES } from '@/lib/locales';
import { useErrorText } from '@/lib/query/use-error-text';
import { useUnsavedChanges } from '@/lib/unsaved';
import { useRefreshGuests, weddingPath } from './queries';
import { useEventLabel } from './toolbar';

type Source = 'paste' | 'file';
type Mapping = ImportPreviewDto['mapping'];
const SKIP = 'skip';
/** A list of hundreds is checked by its numbers, not by scrolling through all of it. */
const SHOWN = 40;

export function ImportFlow({
  weddingId,
  events,
  locales,
  defaultLocale,
  canEnable,
}: {
  weddingId: string;
  events: readonly EventDto[];
  locales: readonly Locale[];
  defaultLocale: Locale;
  canEnable: boolean;
}) {
  const t = useTranslations('guests.import');
  const guests = useTranslations('guests');
  const label = useEventLabel();
  const router = useRouter();
  const toast = useToast();
  const errorText = useErrorText();
  const refresh = useRefreshGuests(weddingId);
  const base = `${weddingPath(weddingId)}/guests/import`;
  const back = `/app/w/${weddingId}/guests`;

  const [source, setSource] = useState<Source>('paste');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreviewDto | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reading, setReading] = useState(false);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [eventIds, setEventIds] = useState(() => events.map((e) => e.id));
  const [dragging, setDragging] = useState(false);
  const [done, setDone] = useState(false);
  const latest = useRef(0);
  useUnsavedChanges(!done && (text.trim() !== '' || fileName !== null));

  // Only the answer to the newest request may replace the preview.
  const read = async (body: ImportPreviewInput | FormData) => {
    const ticket = ++latest.current;
    setReading(true);
    try {
      const next = await api<ImportPreviewDto>(`${base}/preview`, { method: 'POST', body });
      if (ticket !== latest.current) return;
      setPreview(next);
      setError(null);
    } catch (problem) {
      if (ticket !== latest.current) return;
      setPreview(null);
      setError(problem);
    } finally {
      if (ticket === latest.current) setReading(false);
    }
  };

  const type = (value: string) => {
    setText(value);
    if (!value.trim()) {
      latest.current += 1;
      setPreview(null);
      setError(null);
      setReading(false);
    }
  };

  useEffect(() => {
    if (source !== 'paste' || !text.trim()) return;
    const timer = setTimeout(() => void read({ text }), 600);
    return () => clearTimeout(timer);
    // `read` only closes over state setters and the fixed wedding path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, source]);

  const upload = (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setPreview(null);
    const form = new FormData();
    form.set('file', file);
    void read(form);
  };

  const remap = (mapping: Mapping, hasHeader: boolean) => {
    if (!preview) return;
    setPreview({ ...preview, mapping, hasHeader });
    void read({ importId: preview.importId, mapping, hasHeader });
  };

  const enable = useMutation({
    meta: { silent: true },
    mutationFn: (added: readonly Locale[]) =>
      api(`${weddingPath(weddingId)}/settings`, {
        method: 'PATCH',
        body: { locales: [...locales, ...added] },
      }),
    onSuccess: () => {
      router.refresh();
      if (!preview) return;
      const { importId, mapping, hasHeader } = preview;
      void read({ importId, mapping, hasHeader });
    },
  });

  // A double click arrives before the button has turned into its busy state.
  const sending = useRef(false);
  const commit = useMutation({
    meta: { silent: true },
    onError: () => {
      sending.current = false;
    },
    mutationFn: () => {
      const file = preview!.source !== 'text';
      const body: ImportCommitInput = {
        importId: preview!.importId,
        skipDuplicates,
        eventIds,
        ...(file ? { mapping: preview!.mapping, hasHeader: preview!.hasHeader } : {}),
      };
      return api<ImportResultDto>(`${base}/commit`, { method: 'POST', body });
    },
    onSuccess: async (result) => {
      setDone(true);
      await refresh();
      toast({
        message: t('added', { guests: result.guests, households: result.households }),
      });
      router.push(back);
      router.refresh();
    },
  });

  const duplicates = preview?.duplicates ?? [];
  const existing = preview?.summary.existingDuplicates ?? 0;
  const adding = preview ? preview.summary.guests - (skipDuplicates ? existing : 0) : 0;
  const duplicateRows = new Set(duplicates.map((d) => `${d.row}/${d.name}`));

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    upload(event.dataTransfer.files[0]);
  };

  return (
    <div className="max-w-5xl">
      <ButtonLink href={back} variant="quiet" size="sm" icon={ArrowLeft} className="mb-3 -ml-3">
        {guests('title')}
      </ButtonLink>
      <PageHeader title={t('title')} description={t('intro')} />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-4">
          <Segmented<Source>
            label={t('source')}
            value={source}
            onValueChange={(next) => {
              latest.current += 1;
              setSource(next);
              setPreview(null);
              setError(null);
              setReading(false);
              setFileName(null);
              if (next === 'paste' && text.trim()) void read({ text });
            }}
            block
            options={[
              { value: 'paste', label: t('paste') },
              { value: 'file', label: t('file') },
            ]}
          />
          {source === 'paste' ? (
            <>
              <Field label={t('list')} hint={t('listHint')}>
                <Textarea
                  rows={12}
                  value={text}
                  onChange={(event) => type(event.target.value)}
                  placeholder={t('example')}
                  spellCheck={false}
                />
              </Field>
            </>
          ) : (
            <label
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={drop}
              className={cx(
                'flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-l border border-dashed bg-surface p-6 text-center transition-colors has-focus-visible:outline-2 has-focus-visible:outline-accent',
                dragging ? 'border-accent bg-accent-soft' : 'border-control',
              )}
            >
              <FileUp size={20} aria-hidden="true" className="text-text-muted" />
              <span className="font-medium break-all">{fileName ?? t('choose')}</span>
              <span className="text-caption text-text-muted">{t('fileHint')}</span>
              <input
                type="file"
                accept=".csv,.xlsx,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                onChange={(event) => {
                  upload(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </label>
          )}

          {preview && preview.source !== 'text' ? (
            <section aria-labelledby="mapping-title" className="grid gap-2">
              <h2 id="mapping-title" className="font-display text-display-s">
                {t('columns')}
              </h2>
              <Checkbox
                label={t('hasHeader')}
                checked={preview.hasHeader}
                onChange={(event) => remap(preview.mapping, event.target.checked)}
              />
              <ul className="border-t border-line-strong">
                {preview.columns.map((column) => {
                  const field = (Object.keys(preview.mapping) as ImportField[]).find(
                    (f) => preview.mapping[f] === column.index,
                  );
                  const title = column.header || t('column', { n: column.index + 1 });
                  return (
                    <li
                      key={column.index}
                      className="grid grid-cols-[minmax(0,1fr)_minmax(0,11rem)] items-center gap-3 border-b border-line py-2"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{title}</span>
                        <span className="block truncate text-caption text-text-muted">
                          {column.sample.filter(Boolean).join(', ') || t('emptyColumn')}
                        </span>
                      </span>
                      <Select
                        aria-label={t('columnMeans', { column: title })}
                        value={field ?? SKIP}
                        onValueChange={(value) => {
                          // A field comes from one column only, and a column fills one field.
                          const next = Object.fromEntries(
                            Object.entries(preview.mapping).filter(
                              ([f, index]) => index !== column.index && f !== value,
                            ),
                          ) as Mapping;
                          if (value !== SKIP) next[value as ImportField] = column.index;
                          remap(next, preview.hasHeader);
                        }}
                        options={[
                          { value: SKIP, label: t('skip') },
                          ...IMPORT_FIELDS.map((f) => ({ value: f, label: t(`field.${f}`) })),
                        ]}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>

        <section aria-label={t('preview')} aria-busy={reading} className="grid content-start gap-4">
          {error ? <InlineError>{errorText(error)}</InlineError> : null}
          {!preview ? (
            <div className="flex min-h-40 items-center justify-center gap-2 rounded-l border border-dashed border-line-strong p-6 text-center text-text-muted">
              {reading ? (
                <>
                  <Spinner /> {t('reading')}
                </>
              ) : (
                t('previewEmpty')
              )}
            </div>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-3 border-b border-line-strong pb-2">
                <div role="status">
                  <h2 className="font-display text-display-s">
                    {t('found', {
                      guests: preview.summary.guests,
                      households: preview.summary.households,
                    })}
                  </h2>
                </div>
                {reading ? <Spinner /> : null}
              </div>
              {preview.summary.plusOnes > 0 ? (
                <p className="text-small text-text-muted">
                  {t('plusOnes', { count: preview.summary.plusOnes })}
                </p>
              ) : null}

              {preview.disabledLocales.length > 0 ? (
                <Notice tone="warn">
                  <ul>
                    {preview.disabledLocales.map(({ locale, households }) => (
                      <li key={locale}>
                        {t('languageOff', {
                          language: LOCALE_NAMES[locale].name,
                          fallback: LOCALE_NAMES[defaultLocale].name,
                          count: households,
                        })}
                      </li>
                    ))}
                  </ul>
                  {canEnable ? (
                    <Button
                      className="mt-2"
                      loading={enable.isPending}
                      onClick={() => enable.mutate(preview.disabledLocales.map((d) => d.locale))}
                    >
                      {t('enableLanguages', {
                        languages: preview.disabledLocales
                          .map((d) => LOCALE_NAMES[d.locale].name)
                          .join(', '),
                      })}
                    </Button>
                  ) : null}
                  {enable.error ? <InlineError>{errorText(enable.error)}</InlineError> : null}
                </Notice>
              ) : null}

              {preview.issues.length > 0 ? (
                <Notice tone="warn">
                  <p className="font-medium">{t('issues', { count: preview.issues.length })}</p>
                  <ul className="mt-1 max-h-40 overflow-y-auto" tabIndex={0}>
                    {preview.issues.map((issue, index) => (
                      <li key={index}>
                        {t('issueRow', {
                          row: issue.row,
                          problem: t(`issue.${issue.code}`),
                        })}
                        {issue.field && t.has(`field.${issue.field}`)
                          ? ` (${t(`field.${issue.field}` as 'field.phone')})`
                          : ''}
                        {issue.fatal ? ` · ${t('rowSkipped')}` : ` · ${t('fieldSkipped')}`}
                      </li>
                    ))}
                  </ul>
                </Notice>
              ) : null}

              {duplicates.length > 0 ? (
                <Notice tone="info">
                  <p className="font-medium">{t('duplicates', { count: duplicates.length })}</p>
                  <ul className="mt-1 max-h-32 overflow-y-auto" tabIndex={0}>
                    {duplicates.map((d, index) => (
                      <li key={index}>
                        {t(d.kind === 'existing' ? 'duplicateExisting' : 'duplicateFile', {
                          row: d.row,
                          name: d.name,
                        })}
                      </li>
                    ))}
                  </ul>
                  {existing > 0 ? (
                    <Checkbox
                      label={t('skipDuplicates')}
                      checked={skipDuplicates}
                      onChange={(event) => setSkipDuplicates(event.target.checked)}
                    />
                  ) : null}
                </Notice>
              ) : null}

              <ul className="max-h-96 overflow-y-auto border-b border-line" tabIndex={0}>
                {preview.households.slice(0, SHOWN).map((household, index) => (
                  <li key={index} className="border-t border-line py-2 first:border-t-0">
                    <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="font-medium wrap-anywhere">{household.name}</span>
                      <span className="text-caption text-text-muted tabular-nums">
                        {household.phoneE164 ?? household.email}
                      </span>
                    </p>
                    <p className="text-small text-text-secondary">
                      {household.guests.map((guest, at) => (
                        <span key={at}>
                          {at > 0 ? ', ' : ''}
                          {`${guest.firstName} ${guest.lastName}`.trim()}
                          {guest.ageGroup !== 'adult' ? (
                            <Tag className="ml-1">{guests(`ageTag.${guest.ageGroup}`)}</Tag>
                          ) : null}
                          {duplicateRows.has(
                            `${guest.row}/${`${guest.firstName} ${guest.lastName}`.trim()}`,
                          ) ? (
                            <Badge tone="warn" className="ml-1">
                              {t('already')}
                            </Badge>
                          ) : null}
                        </span>
                      ))}
                      {household.plusOnes > 0 ? (
                        <Tag className="ml-1">+{household.plusOnes}</Tag>
                      ) : null}
                    </p>
                  </li>
                ))}
              </ul>
              {preview.households.length > SHOWN ? (
                <p className="text-caption text-text-muted">
                  {t('andMore', { count: preview.households.length - SHOWN })}
                </p>
              ) : null}

              {events.length > 0 ? (
                <fieldset>
                  <legend className="font-medium">{guests('form.invitedTo')}</legend>
                  {events.map((event) => (
                    <Checkbox
                      key={event.id}
                      label={label(event)}
                      checked={eventIds.includes(event.id)}
                      onChange={(e) =>
                        setEventIds((ids) =>
                          e.target.checked
                            ? [...ids, event.id]
                            : ids.filter((id) => id !== event.id),
                        )
                      }
                    />
                  ))}
                </fieldset>
              ) : null}

              {commit.error ? <InlineError>{errorText(commit.error)}</InlineError> : null}
              <div className="sticky bottom-[calc(var(--tabbar-height)+env(safe-area-inset-bottom))] -mx-4 border-t border-line bg-bg px-4 py-3 md:static md:mx-0 md:border-0 md:p-0">
                <Button
                  variant="primary"
                  size="lg"
                  block
                  loading={commit.isPending}
                  disabled={adding <= 0 || reading || done}
                  onClick={() => {
                    if (sending.current) return;
                    sending.current = true;
                    commit.mutate();
                  }}
                >
                  {adding > 0 ? t('commit', { count: adding }) : t('nothing')}
                </Button>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
