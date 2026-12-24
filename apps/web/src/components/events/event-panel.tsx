'use client';

import { useMutation } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type {
  CreateEventInput,
  EventDeletionImpact,
  EventDto,
  UpdateEventInput,
} from '@wp/core/contracts/events';
import { EVENT_KINDS } from '@wp/core/contracts/events';
import { Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Disclosure } from '@/components/wedding/disclosure';
import { SidePanel } from '@/components/wedding/side-panel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/dialog';
import { DateField, TimeField } from '@/components/ui/date-time';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { readDraft, useDraft } from '@/lib/query/draft';
import { useErrorText } from '@/lib/query/use-error-text';
import { LocalizedFields, texts, textValue } from './localized-fields';
import { MenuEditor } from './menu-editor';

type Kind = EventDto['kind'];

const coordinates = (lat: number | null, lon: number | null) =>
  lat === null || lon === null ? '' : `${lat}, ${lon}`;

/** "49.8419, 24.0316", the way map apps copy it. */
function parseCoordinates(value: string): [number, number] | null | 'invalid' {
  if (!value.trim()) return null;
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(value);
  if (!match) return 'invalid';
  const [lat, lon] = [Number(match[1]), Number(match[2])];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon] : 'invalid';
}

export function EventPanel({
  weddingId,
  event,
  weddingDate,
  locales,
  households,
  canWrite,
  title,
  onClose,
  onSaved,
  onChanged,
}: {
  weddingId: string;
  /** Absent: a new event. */
  event?: EventDto;
  weddingDate: string;
  locales: readonly Locale[];
  /** Households on the list, to offer inviting them to a new event. */
  households: number;
  canWrite: boolean;
  title: string;
  onClose: () => void;
  onSaved: (event: EventDto) => void;
  onChanged: () => Promise<unknown>;
}) {
  const t = useTranslations('events');
  const common = useTranslations('common');
  const errorText = useErrorText();
  const toast = useToast();
  const base = `/weddings/${weddingId}/events`;

  const [initial] = useState(() => ({
    kind: event?.kind ?? ('other' as Kind),
    title: texts(event?.title),
    date: event?.date ?? weddingDate,
    startTime: event?.startTime ?? '',
    endTime: event?.endTime ?? '',
    venueName: event?.venueName ?? '',
    address: event?.address ?? '',
    mapUrl: event?.mapUrl ?? '',
    point: coordinates(event?.latitude ?? null, event?.longitude ?? null),
    dressCode: texts(event?.dressCode),
    description: texts(event?.description),
  }));
  const draftKey = `event:${weddingId}:${event?.id ?? 'new'}`;
  // Typed before the page was reloaded to sign in again.
  const [draft, setDraft] = useState(() => readDraft<typeof initial>(draftKey) ?? initial);
  const [saved, setSaved] = useState(initial);
  const [inviteAll, setInviteAll] = useState(true);
  const [tried, setTried] = useState(false);
  const [impact, setImpact] = useState<EventDeletionImpact | null>(null);
  const set = <K extends keyof typeof initial>(key: K, value: (typeof initial)[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const point = parseCoordinates(draft.point);
  const problems = {
    title: draft.kind === 'other' && textValue(draft.title) === null,
    date: !draft.date,
    startTime: !draft.startTime,
    mapUrl: draft.mapUrl.trim() !== '' && !/^https:\/\/\S+\.\S+/.test(draft.mapUrl.trim()),
    point: point === 'invalid',
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const forget = useDraft(draftKey, draft, canWrite && dirty);

  const save = useMutation({
    meta: { silent: true },
    mutationFn: () => {
      const [latitude, longitude] = Array.isArray(point) ? point : [null, null];
      const body: UpdateEventInput = {
        kind: draft.kind,
        title: textValue(draft.title),
        date: draft.date,
        startTime: draft.startTime,
        endTime: draft.endTime || null,
        venueName: draft.venueName.trim() || null,
        address: draft.address.trim() || null,
        mapUrl: draft.mapUrl.trim() || null,
        latitude,
        longitude,
        dressCode: textValue(draft.dressCode),
        description: textValue(draft.description),
      };
      return event
        ? api<EventDto>(`${base}/${event.id}`, { method: 'PATCH', body })
        : api<EventDto>(base, {
            method: 'POST',
            body: { ...body, inviteAll } as CreateEventInput,
          });
    },
    onSuccess: async (next) => {
      setSaved(draft);
      forget();
      await onChanged();
      toast({ message: common('saved') });
      onSaved(next);
    },
  });

  const remove = useMutation({
    meta: { silent: true },
    mutationFn: (confirm: boolean) =>
      api(`${base}/${event!.id}?confirm=${String(confirm)}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await onChanged();
      toast({ message: t('deleted') });
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'confirmation_required') {
        setImpact(error.details as EventDeletionImpact);
      }
    },
  });
  const [askDelete, setAskDelete] = useState(false);
  const removeFailed =
    remove.error &&
    !(remove.error instanceof ApiError && remove.error.code === 'confirmation_required');

  const submit = (formEvent: FormEvent) => {
    formEvent.preventDefault();
    setTried(true);
    if (Object.values(problems).some(Boolean)) {
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('#event-form [aria-invalid]')?.focus(),
      );
      return;
    }
    save.mutate();
  };
  const problem = (bad: boolean, message: string) => (tried && bad ? message : null);

  return (
    <SidePanel
      open
      onClose={() => {
        forget();
        onClose();
      }}
      dirty={canWrite && dirty}
      title={title}
      footer={
        canWrite ? (
          <>
            {event ? (
              <Button
                variant="destructive"
                icon={Trash2}
                className="mr-auto"
                loading={remove.isPending}
                onClick={() => setAskDelete(true)}
              >
                {common('delete')}
              </Button>
            ) : null}
            <Button
              type="submit"
              form="event-form"
              variant="primary"
              loading={save.isPending}
              disabled={Boolean(event) && !dirty}
            >
              {event ? common('save') : t('add')}
            </Button>
          </>
        ) : null
      }
    >
      <div className="grid gap-4">
        <form id="event-form" onSubmit={submit} method="post" noValidate className="grid gap-4">
          {save.error ? <InlineError>{errorText(save.error)}</InlineError> : null}
          {removeFailed ? <InlineError>{errorText(remove.error)}</InlineError> : null}
          <fieldset disabled={!canWrite} className="grid min-w-0 gap-4">
            <Field label={t('form.kind')}>
              <Select
                value={draft.kind}
                disabled={!canWrite}
                onValueChange={(value) => set('kind', value as Kind)}
                options={EVENT_KINDS.map((value) => ({
                  value,
                  // "Gathering" is what guests see without a title; here it is a choice.
                  label: value === 'other' ? t('form.otherKind') : t(`kind.${value}`),
                }))}
              />
            </Field>
            <LocalizedFields
              label={t('form.title')}
              hint={draft.kind === 'other' ? undefined : t('form.titleHint')}
              locales={locales}
              value={draft.title}
              onChange={(value) => set('title', value)}
              maxLength={80}
              error={problem(problems.title, t('form.titleMissing'))}
            />
            <Field label={t('form.date')} error={problem(problems.date, t('form.dateMissing'))}>
              <DateField value={draft.date} onChange={(e) => set('date', e.target.value)} />
            </Field>
            <div className="grid gap-3 min-[420px]:grid-cols-2">
              <Field
                label={t('form.start')}
                error={problem(problems.startTime, t('form.startMissing'))}
              >
                <TimeField
                  value={draft.startTime}
                  onChange={(e) => set('startTime', e.target.value)}
                />
              </Field>
              <Field label={t('form.end')} optional>
                <TimeField value={draft.endTime} onChange={(e) => set('endTime', e.target.value)} />
              </Field>
            </div>
            <Field label={t('form.venue')}>
              <Input
                value={draft.venueName}
                onChange={(e) => set('venueName', e.target.value)}
                maxLength={160}
                autoComplete="off"
              />
            </Field>
            <Field label={t('form.address')}>
              <Input
                value={draft.address}
                onChange={(e) => set('address', e.target.value)}
                maxLength={300}
                autoComplete="off"
              />
            </Field>
            <Field
              label={t('form.mapUrl')}
              hint={t('form.mapHint')}
              error={problem(problems.mapUrl, t('form.mapInvalid'))}
            >
              <Input
                type="url"
                inputMode="url"
                value={draft.mapUrl}
                onChange={(e) => set('mapUrl', e.target.value)}
                maxLength={2000}
                autoComplete="off"
              />
            </Field>
            <Disclosure summary={t('form.more')} defaultOpen={draft.point !== ''}>
              <Field
                label={t('form.point')}
                hint={t('form.pointHint')}
                error={problem(problems.point, t('form.pointInvalid'))}
              >
                <Input
                  value={draft.point}
                  onChange={(e) => set('point', e.target.value)}
                  autoComplete="off"
                />
              </Field>
            </Disclosure>
            <LocalizedFields
              label={t('form.dressCode')}
              hint={t('form.dressCodeHint')}
              locales={locales}
              value={draft.dressCode}
              onChange={(value) => set('dressCode', value)}
              maxLength={300}
            />
            <LocalizedFields
              label={t('form.description')}
              hint={t('form.descriptionHint')}
              locales={locales}
              value={draft.description}
              onChange={(value) => set('description', value)}
              maxLength={2000}
              multiline
            />
            {!event && households > 0 ? (
              <Checkbox
                label={t('form.inviteAll', { count: households })}
                checked={inviteAll}
                onChange={(e) => setInviteAll(e.target.checked)}
              />
            ) : null}
          </fieldset>
        </form>
        {event && canWrite ? (
          <MenuEditor weddingId={weddingId} event={event} locales={locales} onChanged={onChanged} />
        ) : !event ? (
          <p className="border-t border-line pt-4 text-small text-text-muted">{t('menu.later')}</p>
        ) : null}
      </div>

      <ConfirmDialog
        open={askDelete}
        onOpenChange={setAskDelete}
        title={t('deleteTitle', { name: title })}
        description={t('deleteBody')}
        confirmLabel={t('deleteConfirm')}
        onConfirm={async () => {
          // With answers or seats at stake the API asks once more and names the numbers.
          await remove.mutateAsync(false).catch((error: unknown) => {
            if (!(error instanceof ApiError && error.code === 'confirmation_required')) throw error;
          });
        }}
      />
      <ConfirmDialog
        open={impact !== null}
        onOpenChange={(open) => !open && setImpact(null)}
        title={t('lossTitle')}
        description={t('lossBody', { answers: impact?.answers ?? 0, seats: impact?.seats ?? 0 })}
        confirmLabel={t('deleteConfirm')}
        onConfirm={() => remove.mutateAsync(true)}
      />
    </SidePanel>
  );
}
