'use client';

import type { TimelineItemDto } from '@wp/core/contracts/timeline';
import { defaultDayOffset } from '@wp/core/timeline';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormDialog } from '@/components/budget/form-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { TimeField } from '@/components/ui/date-time';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { dayPlanWrite } from '@/lib/query/day-plan';
import { ApiError } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';
import { type ContactEvent, missingChoice } from './contact-model';
import { useContacts } from './contact-queries';
import { focusInvalidField, useDialogSave } from './dialog-save';
import { QueryError } from './query-state';

export function ItemDialog({
  weddingId,
  eventId: initialEvent,
  events,
  item,
  onClose,
}: {
  weddingId: string;
  eventId: string;
  events: (ContactEvent & { startTime: string })[];
  item: TimelineItemDto | null;
  onClose: () => void;
}) {
  const t = useTranslations('timeline');
  const errorText = useErrorText();
  const client = useQueryClient();
  const contacts = useContacts(weddingId);
  const submission = useDialogSave();
  const [eventId, setEventId] = useState(initialEvent);
  const event = events.find((e) => e.id === eventId);
  const eventGone = !event;
  const [initial] = useState(() => ({
    startTime: item?.startTime ?? '',
    dayOffset: String(item?.dayOffset ?? 0),
    duration: item?.durationMin ? String(item.durationMin) : '',
    title: item?.title ?? '',
    description: item?.description ?? '',
    responsible: item?.responsible ?? '',
    contact: item?.responsibleContact?.id ?? 'none',
    location: item?.location ?? '',
  }));
  const [values, setValues] = useState(initial);
  // Until the day is picked by hand, a new item's time decides which day it is on.
  const [dayPicked, setDayPicked] = useState(item !== null);
  const [shiftFollowing, setShiftFollowing] = useState(false);
  const [tried, setTried] = useState(false);
  const set = (patch: Partial<typeof initial>) => setValues((old) => ({ ...old, ...patch }));
  const dirty = Object.entries(initial).some(
    ([key, value]) => values[key as keyof typeof initial] !== value,
  );

  const reload = async () => {
    await client.invalidateQueries({ queryKey: ['timeline', weddingId] });
    onClose();
  };
  const save = useMutation({
    // Offline, fail and say so: a paused save only spins.
    mutationKey: ['timeline', weddingId],
    networkMode: 'always',
    mutationFn: (body: object) =>
      dayPlanWrite(
        client,
        weddingId,
        `/weddings/${weddingId}/timeline/items${item ? `/${item.id}` : ''}`,
        {
          method: item ? 'PATCH' : 'POST',
          body,
        },
      ),
    meta: { silent: true },
    onSuccess: reload,
  });
  const remove = useMutation({
    mutationKey: ['timeline', weddingId],
    networkMode: 'always',
    mutationFn: () =>
      dayPlanWrite(client, weddingId, `/weddings/${weddingId}/timeline/items/${item!.id}`, {
        method: 'DELETE',
      }),
    onSuccess: reload,
  });

  const contactGone =
    values.contact !== 'none' && missingChoice(values.contact, contacts.data?.contacts);
  const duration = values.duration.trim() ? Number(values.duration) : null;
  const badDuration =
    duration !== null && !(Number.isInteger(duration) && duration >= 1 && duration <= 1440);
  const failure = save.error;
  const movedOut =
    failure instanceof ApiError && failure.code === 'validation_failed' && shiftFollowing;

  return (
    <FormDialog
      title={t(item ? 'form.editTitle' : 'form.newTitle')}
      dirty={dirty}
      pending={submission.saving || save.isPending}
      error={failure ? (movedOut ? t('form.outOfRange') : errorText(failure)) : null}
      submitLabel={item ? undefined : t('form.add')}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (!values.startTime || !values.title.trim() || badDuration || contactGone || eventGone) {
          focusInvalidField();
          return;
        }
        const body = {
          startTime: values.startTime,
          dayOffset: Number(values.dayOffset),
          durationMin: duration,
          title: values.title.trim(),
          description: values.description.trim() || null,
          responsible: values.responsible.trim() || null,
          ...(values.contact !== initial.contact
            ? { responsibleContactId: values.contact === 'none' ? null : values.contact }
            : {}),
          location: values.location.trim() || null,
        };
        void submission.run(
          () => save.mutateAsync(item ? { ...body, shiftFollowing } : { ...body, eventId }),
          () => {},
          () => {},
        );
      }}
      remove={
        item
          ? {
              label: t('deleteConfirm'),
              title: t('deleteTitle'),
              description: t('deleteBody', { name: item.title }),
              onConfirm: () => remove.mutateAsync(),
            }
          : null
      }
    >
      {!item && (eventGone || eventId !== initialEvent) ? (
        <Field label={t('contacts.event')} error={eventGone && t('contacts.eventGone')}>
          <Select
            value={event?.id ?? ''}
            disabled={submission.saving}
            placeholder={t('contacts.chooseEvent')}
            options={events.map((e) => ({ value: e.id, label: `${e.name} · ${e.date}` }))}
            onValueChange={submission.idle((id: string) => {
              setEventId(id);
              const next = events.find((e) => e.id === id);
              if (!dayPicked && values.startTime && next)
                set({ dayOffset: String(defaultDayOffset(values.startTime, next.startTime)) });
              save.reset();
            })}
          />
        </Field>
      ) : null}
      <Field
        label={t('form.title')}
        error={tried && !values.title.trim() ? t('form.titleMissing') : undefined}
        required
      >
        <Input
          value={values.title}
          maxLength={160}
          onChange={(e) => set({ title: e.target.value })}
        />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field
          label={t('form.time')}
          error={tried && !values.startTime ? t('form.timeMissing') : undefined}
          required
        >
          <TimeField
            value={values.startTime}
            onChange={(e) => {
              const startTime = e.target.value;
              set({
                startTime,
                ...(dayPicked || !event
                  ? {}
                  : { dayOffset: String(defaultDayOffset(startTime, event.startTime)) }),
              });
            }}
          />
        </Field>
        <Field label={t('form.duration')} error={badDuration ? t('form.badDuration') : undefined}>
          <Input
            inputMode="numeric"
            value={values.duration}
            onChange={(e) => set({ duration: e.target.value })}
          />
        </Field>
      </div>
      <Field label={t('form.day')}>
        <Select
          value={values.dayOffset}
          disabled={submission.saving}
          onValueChange={submission.idle((value: string) => {
            setDayPicked(true);
            set({ dayOffset: value });
          })}
          options={[
            { value: '0', label: t('form.day0') },
            { value: '1', label: t('form.day1') },
            { value: '2', label: t('form.day2') },
          ]}
        />
      </Field>
      {item ? (
        <Checkbox
          label={t('form.shiftFollowing')}
          checked={shiftFollowing}
          onChange={(e) => setShiftFollowing(e.target.checked)}
        />
      ) : null}
      <Field label={t('form.location')} optional>
        <Input
          value={values.location}
          maxLength={160}
          onChange={(e) => set({ location: e.target.value })}
        />
      </Field>
      <Field
        className="grid-cols-1"
        label={t('form.contact')}
        error={contactGone && t('form.contactGone')}
      >
        <Select
          wrapOptions
          disabled={!contacts.data || submission.saving}
          value={contactGone ? '' : values.contact}
          placeholder={t('form.chooseContact')}
          onValueChange={submission.idle((contact: string) => {
            if (save.error instanceof ApiError && save.error.status === 404) save.reset();
            set({ contact });
          })}
          options={[
            { value: 'none', label: t('form.noContact') },
            ...(!contacts.data && item?.responsibleContact
              ? [{ value: item.responsibleContact.id, label: item.responsibleContact.name }]
              : []),
            ...(contacts.data?.contacts ?? []).map((c) => ({
              value: c.id,
              label: `${c.name} · ${t(`contacts.roles.${c.role}`)}`,
            })),
          ]}
        />
      </Field>
      {contacts.isError ? <QueryError query={contacts} /> : null}
      <Field label={t('form.responsible')} optional>
        <Input
          value={values.responsible}
          maxLength={120}
          onChange={(e) => set({ responsible: e.target.value })}
        />
      </Field>
      <Field label={t('form.description')} optional>
        <Textarea
          value={values.description}
          maxLength={2000}
          onChange={(e) => set({ description: e.target.value })}
        />
      </Field>
    </FormDialog>
  );
}
