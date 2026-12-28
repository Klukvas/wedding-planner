'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  DAY_CONTACT_ROLES,
  type CreateDayContactInput,
  type DayContactDto,
  type DayContactListDto,
  type DayContactRole,
  type UpdateDayContactInput,
} from '@wp/core/contracts/day-contacts';
import type { EventListDto } from '@wp/core/contracts/events';
import { emailSchema } from '@wp/core/contracts/common';
import { contactPhone } from '@wp/core/timeline';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { FormDialog } from '@/components/budget/form-dialog';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { TimeField } from '@/components/ui/date-time';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input, PhoneInput, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { ApiError } from '@/lib/api/client';
import { planEventsKey, refreshDayPlan, uncertainResult } from '@/lib/query/day-plan';
import { useErrorText } from '@/lib/query/use-error-text';
import {
  copiedSource,
  erasedOnCreate,
  missingChoice,
  needsShareConfirmation,
  type Candidate,
  type ContactEdit,
  type ContactEvent,
} from './contact-model';
import { useRemoveContact, useSaveContact } from './contact-queries';
import { creationAttempt } from './creation';
import { focusInvalidField, useDialogSave } from './dialog-save';
import { ContactSourcePicker } from './contact-source-picker';

export function ContactDialog({
  weddingId,
  events,
  list,
  editing,
  onClose,
  onReload,
}: {
  weddingId: string;
  events: ContactEvent[];
  list: DayContactListDto;
  editing: ContactEdit;
  onClose: () => void;
  onReload: (contact: DayContactDto) => void;
}) {
  const { contact } = editing;
  const latestContact = list.contacts.find((row) => row.id === contact?.id);
  const t = useTranslations('timeline.contacts');
  const common = useTranslations('common');
  const errorText = useErrorText();
  const toast = useToast();
  const client = useQueryClient();
  const [requestId] = useState(creationAttempt);
  const submission = useDialogSave();
  const alert = useRef<HTMLDivElement>(null);
  const [initial] = useState(() => ({
    name: contact?.name ?? '',
    role: contact?.role ?? editing.role ?? 'other',
    eventId: contact?.eventId ?? editing.eventId ?? 'all',
    company: contact?.company ?? '',
    phone: contact?.phoneE164 ?? '',
    email: contact?.email ?? '',
    arrivalTime: contact?.arrivalTime ?? '',
    callFor: contact?.callFor ?? '',
    privateNote: contact?.privateNote ?? '',
    sortOrder: String(contact?.sortOrder ?? 0),
  }));
  const [values, setValues] = useState(initial);
  const set = (patch: Partial<typeof initial>) => {
    if (!submission.busy()) setValues((old) => ({ ...old, ...patch }));
  };
  const [source, setSource] = useState<CreateDayContactInput['source']>('manual');
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [confirmation, setConfirmation] = useState(false);
  const [tried, setTried] = useState(false);
  function changeSource(next: typeof source) {
    setSource(next);
    setSelected(null);
    setTried(false);
    if (source === 'vendor') setValues((old) => ({ ...old, company: '' }));
  }
  const refused =
    (source === 'vendor' && !list.canCopyVendors) || (source === 'guest' && !list.canCopyGuests);
  useEffect(() => {
    if (refused) onClose();
  }, [refused, onClose]);
  const manual = source === 'manual';
  const dirty =
    Boolean(selected) ||
    Object.entries(initial).some(([k, v]) => values[k as keyof typeof initial] !== v);
  const save = useSaveContact(weddingId, contact?.id);
  const send = (body: CreateDayContactInput | UpdateDayContactInput) =>
    submission.run(
      () => save.mutateAsync(body),
      () => {
        toast({ message: common('saved') });
        onClose();
      },
      (error) => {
        if (contact && needsShareConfirmation(error)) setConfirmation(true);
        if (!('source' in body)) return;
        if (body.source !== 'manual' && error instanceof ApiError && error.status === 404) {
          const events = client.getQueryData<EventListDto>(planEventsKey(weddingId));
          if (!missingChoice(body.eventId, events?.events)) changeSource(body.source);
          return;
        }
        if (!(error instanceof ApiError) || error.code !== 'stale_version') return;
        // Picking the same source again would repeat the request id of the erased contact.
        if (body.source !== 'manual' && erasedOnCreate(error)) return;
        changeSource(body.source);
        if (body.source === 'manual') setValues(initial);
      },
    );
  const remove = useRemoveContact(weddingId, () => {
    toast({ message: t('deleted') });
    onClose();
  });
  const reload = useMutation({
    mutationKey: ['day-contacts', weddingId],
    mutationFn: async () => {
      await refreshDayPlan(client, weddingId);
      const data = client.getQueryState<DayContactListDto>(['day-contacts', weddingId]);
      if (data?.error) throw data.error;
      const latest = data?.data?.contacts.find((c) => c.id === contact?.id);
      if (!latest) throw new ApiError('not_found', 404);
      return latest;
    },
  });
  const pending = submission.saving || remove.isPending || reload.isPending;
  const locked = pending || confirmation;
  const deletion = list.canWrite && contact && remove.action(contact, latestContact);
  const failure = needsShareConfirmation(save.error) ? remove.error : (save.error ?? remove.error);
  useEffect(() => {
    if (!failure) return;
    alert.current?.focus();
    alert.current?.scrollIntoView({ block: 'nearest' });
  }, [failure]);
  const conflict = failure instanceof ApiError && failure.code === 'stale_version';
  const stale = Boolean(contact) && conflict;
  const phone = values.phone.trim() || null;
  const badPhone = manual && phone && !contactPhone(phone, 'Europe/Kyiv');
  const badEmail = values.email.trim() && !emailSchema.safeParse(values.email).success;
  const badOrder = !/^\d+$/.test(values.sortOrder) || Number(values.sortOrder) > 10000;
  const missing = manual ? !values.name.trim() : !selected;
  const eventGone = values.eventId !== 'all' && missingChoice(values.eventId, events);
  const invalid = eventGone || missing || badPhone || badEmail || badOrder;

  const submit = (confirmed = false) => {
    if (pending || submission.busy() || !list.canWrite || (confirmation && !confirmed)) return;
    setTried(true);
    if (invalid || stale) {
      focusInvalidField();
      return;
    }
    const fields = {
      role: values.role,
      company: values.company.trim() || null,
      email: values.email.trim() || null,
      eventId: values.eventId === 'all' ? null : values.eventId,
      arrivalTime: values.arrivalTime || null,
      callFor: values.callFor.trim() || null,
      privateNote: values.privateNote.trim() || null,
    };
    const name = values.name.trim();
    if (contact) {
      setConfirmation(false);
      return send({
        ...fields,
        name,
        phone,
        version: contact.version,
        sortOrder: Number(values.sortOrder),
        ...(confirmed ? { confirmActiveShare: true } : {}),
      });
    }
    const body =
      source === 'manual'
        ? { ...fields, source, name, phone }
        : { ...fields, ...copiedSource(source, selected!) };
    return send({ ...body, requestId: requestId(body) });
  };
  if (refused) return null;
  return (
    <FormDialog
      title={t(contact ? 'editTitle' : 'add')}
      dirty={dirty}
      pending={pending}
      error={null}
      submitLabel={
        contact ? undefined : t(selected && !selected.phoneE164 ? 'addWithoutPhone' : 'add')
      }
      onClose={() => {
        if (!pending && !submission.busy()) onClose();
      }}
      onSubmit={() => void submit()}
      remove={
        deletion && !submission.saving && !stale
          ? {
              label: t('delete'),
              title: t('deleteTitle'),
              description: deletion.description,
              onConfirm: () => {
                save.reset();
                return deletion.onConfirm();
              },
            }
          : null
      }
    >
      <fieldset disabled={locked} className="grid min-w-0 grid-cols-1 gap-4">
        {latestContact?.inActiveShare ? <Notice>{t('live')}</Notice> : null}
        {!contact && (list.canCopyGuests || list.canCopyVendors) ? (
          <Field label={t('source')}>
            <Select
              disabled={locked}
              value={source}
              onValueChange={(next) => {
                if (submission.busy()) return;
                save.reset();
                changeSource(next as typeof source);
              }}
              options={[
                { value: 'manual', label: t('manual') },
                ...(list.canCopyVendors ? [{ value: 'vendor', label: t('vendor') }] : []),
                ...(list.canCopyGuests ? [{ value: 'guest', label: t('guest') }] : []),
              ]}
            />
          </Field>
        ) : null}
        {source === 'manual' ? (
          <>
            <Field label={t('name')} required error={tried && missing ? t('missingName') : null}>
              <Input
                autoComplete="off"
                maxLength={161}
                value={values.name}
                onChange={(e) => set({ name: e.target.value })}
              />
            </Field>
            <Field label={t('phone')} error={tried && badPhone ? t('badPhone') : null}>
              <PhoneInput
                autoComplete="off"
                value={values.phone}
                onChange={(e) => set({ phone: e.target.value })}
              />
            </Field>
          </>
        ) : (
          <>
            <ContactSourcePicker
              key={source}
              source={source}
              weddingId={weddingId}
              selected={selected}
              onPick={(candidate) => {
                if (submission.busy()) return;
                save.reset();
                setSelected(candidate);
                if (source === 'vendor')
                  set({
                    company: candidate && 'company' in candidate ? (candidate.company ?? '') : '',
                  });
              }}
            />
            {tried && missing ? <InlineError>{t('pick')}</InlineError> : null}
          </>
        )}
        <Field label={t('role')} required>
          <Select
            disabled={locked}
            value={values.role}
            onValueChange={(role) => set({ role: role as DayContactRole })}
            options={DAY_CONTACT_ROLES.map((role) => ({ value: role, label: t(`roles.${role}`) }))}
          />
        </Field>
        <Field label={t('company')}>
          <Input
            autoComplete="off"
            value={values.company}
            maxLength={160}
            onChange={(e) => set({ company: e.target.value })}
          />
        </Field>
        <Field label={t('email')} error={tried && badEmail ? t('badEmail') : null}>
          <Input
            type="email"
            autoComplete="off"
            value={values.email}
            maxLength={254}
            onChange={(e) => set({ email: e.target.value })}
          />
        </Field>
        {events.length || values.eventId !== 'all' ? (
          <Field className="grid-cols-1" label={t('event')} error={eventGone && t('eventGone')}>
            <Select
              disabled={locked}
              value={eventGone ? '' : values.eventId}
              placeholder={t('chooseEvent')}
              onValueChange={(eventId) => {
                if (save.error instanceof ApiError && save.error.status === 404) save.reset();
                set({ eventId });
              }}
              options={[
                { value: 'all', label: t('all') },
                ...events.map((e) => ({ value: e.id, label: `${e.name} · ${e.date}` })),
              ]}
            />
          </Field>
        ) : null}
        <Field label={t('arrival')}>
          <TimeField
            value={values.arrivalTime}
            onChange={(e) => set({ arrivalTime: e.target.value })}
          />
        </Field>
        <Field label={t('callFor')}>
          <Textarea
            rows={2}
            maxLength={300}
            value={values.callFor}
            onChange={(e) => set({ callFor: e.target.value })}
          />
        </Field>
        <Field label={t('privateNote')} hint={t('privateHint')}>
          <Textarea
            autoComplete="off"
            maxLength={2000}
            value={values.privateNote}
            onChange={(e) => set({ privateNote: e.target.value })}
          />
        </Field>
        {contact ? (
          <Field label={t('order')} error={tried && badOrder ? t('badOrder') : null}>
            <Input
              inputMode="numeric"
              value={values.sortOrder}
              onChange={(e) => set({ sortOrder: e.target.value })}
            />
          </Field>
        ) : null}
      </fieldset>
      {confirmation ? (
        <ConfirmDialog
          open
          title={t('confirmTitle')}
          description={t('live')}
          tone="primary"
          confirmLabel={common('save')}
          onOpenChange={(open) => {
            if (!open) setConfirmation(false);
          }}
          onConfirm={() => submit(true)}
        />
      ) : null}
      {failure && !stale ? (
        <InlineError ref={alert}>
          {conflict
            ? t(manual || erasedOnCreate(failure) ? 'createStale' : 'sourceChanged')
            : !contact && uncertainResult(failure)
              ? t('uncertain')
              : errorText(failure)}
        </InlineError>
      ) : null}
      {stale ? (
        <InlineError
          ref={alert}
          action={
            <Button
              size="sm"
              loading={reload.isPending}
              onClick={() => reload.mutate(undefined, { onSuccess: onReload })}
            >
              {t('reload')}
            </Button>
          }
        >
          {t('stale')}
        </InlineError>
      ) : null}
    </FormDialog>
  );
}
