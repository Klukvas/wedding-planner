'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { DayContactDto, RefreshVendorPhoneInput } from '@wp/core/contracts/day-contacts';
import { Pencil, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/inline-error';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { ApiError } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';
import { type ContactList, dayPlanWrite, refreshDayPlan } from '@/lib/query/day-plan';
import { CallLink } from './call-link';
import { ContactDialog } from './contact-dialog';
import type { ContactEdit, ContactEvent } from './contact-model';
import { contactsPath, useContacts } from './contact-queries';
import { useDayPlanRevision, LoadingRows, QueryError } from './query-state';

const suggestions = ['coordinator', 'host', 'venue', 'photographer'] as const;

export function Contacts({ weddingId, events }: { weddingId: string; events: ContactEvent[] }) {
  const query = useContacts(weddingId);
  const revision = useDayPlanRevision(weddingId);
  if (!query.data)
    return query.isError || query.data === null ? <QueryError query={query} /> : <LoadingRows />;
  return (
    <ContactListView
      key={revision}
      weddingId={weddingId}
      events={events}
      list={query.data}
      error={query.isError ? <QueryError query={query} /> : null}
    />
  );
}

function ContactListView({
  weddingId,
  events,
  list,
  error,
}: {
  weddingId: string;
  events: ContactEvent[];
  list: ContactList;
  error: React.ReactNode;
}) {
  const t = useTranslations('timeline.contacts');
  const [editing, setEditing] = useState<ContactEdit | null>(null);
  const [filter, setFilter] = useState('all');
  // Confirmation applies to the number shown when the dialog opened.
  const [updating, setUpdating] = useState<DayContactDto | null>(null);
  const client = useQueryClient();
  const toast = useToast();
  const errorText = useErrorText();
  const [warn, setWarn] = useState(false);
  const refresh = useMutation({
    mutationKey: ['day-contacts', weddingId],
    meta: { silent: true },
    mutationFn: () => {
      const contact = updating!;
      return dayPlanWrite(
        client,
        weddingId,
        `${contactsPath(weddingId)}/${contact.id}/refresh-vendor-phone`,
        {
          method: 'POST',
          body: {
            version: contact.version,
            phoneE164: contact.vendorPhoneChange!.phoneE164,
            ...(warn || contact.inActiveShare ? { confirmActiveShare: true } : {}),
            vendorUpdatedAt: contact.vendorPhoneChange!.vendorUpdatedAt,
          } satisfies RefreshVendorPhoneInput,
        },
      );
    },
    gcTime: 0,
    onSuccess: () => {
      toast({ message: t('updated') });
      return refreshDayPlan(client, weddingId);
    },
    onSettled: (_, error) => {
      if (error instanceof ApiError && error.code === 'active_share_confirmation_required') {
        setWarn(true);
        return;
      }
      if (error) toast({ tone: 'error', message: errorText(error) });
      setUpdating(null);
    },
  });
  if (
    updating &&
    (!list.canWrite ||
      !list.canCopyVendors ||
      !list.contacts.some((c) => c.id === updating.id && c.vendorPhoneChange))
  )
    setUpdating(null);
  if (
    editing &&
    (!list.canWrite ||
      (editing.contact && !list.contacts.some((c) => c.id === editing.contact?.id)))
  ) {
    setEditing(null);
  }
  const { contacts, limit, canWrite } = list;
  const eventId = events.some((e) => e.id === filter) ? filter : 'all';
  const visible = contacts.filter((c) => eventId === 'all' || !c.eventId || c.eventId === eventId);
  const add =
    canWrite && contacts.length < limit ? (
      <Button variant="primary" icon={Plus} onClick={() => setEditing({ eventId })}>
        {t('add')}
      </Button>
    ) : null;
  const number = updating?.vendorPhoneChange?.phoneE164;
  return (
    <div className="grid grid-cols-1 gap-4">
      {list.deletionUnknown ? (
        <Notice role="alert" tone="warn">
          {t('deletionUnknown')}
        </Notice>
      ) : null}
      {error}
      {!canWrite ? (
        <Notice>{t('readOnly')}</Notice>
      ) : contacts.length >= limit ? (
        <Notice>{t('limit', { limit })}</Notice>
      ) : null}
      {!contacts.length && list.deletionUnknown ? (
        add
      ) : !contacts.length ? (
        <EmptyState
          className="py-2"
          title={t('emptyTitle')}
          description={t('emptyBody')}
          action={add}
          alternative={
            add ? (
              <div className="flex flex-wrap gap-2">
                {suggestions.map((role) => (
                  <Button key={role} size="sm" onClick={() => setEditing({ role })}>
                    {t(`roles.${role}`)}
                  </Button>
                ))}
              </div>
            ) : null
          }
        />
      ) : (
        <>
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            {add}
            {events.length ? (
              <Select
                className="min-w-0 md:max-w-80"
                aria-label={t('event')}
                value={eventId}
                onValueChange={setFilter}
                options={[
                  { value: 'all', label: t('all') },
                  ...events.map((e) => ({ value: e.id, label: `${e.name} · ${e.date}` })),
                ]}
              />
            ) : null}
          </div>
          {!visible.length ? (
            <Notice action={<Button onClick={() => setFilter('all')}>{t('all')}</Button>}>
              {t('filtered')}
            </Notice>
          ) : null}
          <ul className="divide-y divide-line border-y border-line-strong">
            {visible.map((contact) => {
              const event = events.find((e) => e.id === contact.eventId);
              const hint = contact.vendorPhoneChange;
              return (
                <li
                  key={contact.id}
                  className="grid grid-cols-1 items-start gap-x-4 gap-y-1 py-3 wrap-anywhere md:grid-cols-[minmax(0,1fr)_auto]"
                >
                  <div className="grid min-w-0 gap-1">
                    <p className="text-caption text-text-muted">
                      {[t(`roles.${contact.role}`), contact.company].filter(Boolean).join(' · ')}
                    </p>
                    <p className="font-medium">{contact.name}</p>
                    {event || contact.arrivalTime ? (
                      <p className="text-small text-text-secondary tabular-nums">
                        {[
                          event?.name,
                          contact.arrivalTime && t('arrives', { time: contact.arrivalTime }),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    ) : null}
                    {contact.callFor ? (
                      <p className="text-small whitespace-pre-line">{contact.callFor}</p>
                    ) : null}
                    {contact.email ? (
                      <p className="text-small text-text-secondary">{contact.email}</p>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    {contact.phoneE164 ? (
                      <CallLink name={contact.name} phone={contact.phoneE164} />
                    ) : (
                      <span className="text-small text-text-muted">{t('noPhone')}</span>
                    )}
                    {canWrite ? (
                      <IconButton
                        icon={Pencil}
                        label={t('edit', { name: contact.name })}
                        onClick={() => setEditing({ contact })}
                      />
                    ) : null}
                  </div>
                  {hint ? (
                    <Notice
                      className="col-span-full mt-2"
                      action={
                        canWrite && list.canCopyVendors ? (
                          <Button
                            size="sm"
                            onClick={() => {
                              setWarn(false);
                              setUpdating(contact);
                            }}
                          >
                            {t(hint.phoneE164 ? 'update' : 'clear')}
                          </Button>
                        ) : null
                      }
                    >
                      {hint.phoneE164 ? t('changed', { phone: hint.phoneE164 }) : t('unusable')}
                    </Notice>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {editing && canWrite ? (
        <ContactDialog
          key={editing.contact ? `${editing.contact.id}:${editing.contact.version}` : 'new'}
          weddingId={weddingId}
          events={events}
          list={list}
          editing={editing}
          onClose={() => setEditing(null)}
          onReload={(contact) => setEditing({ contact })}
        />
      ) : null}
      <ConfirmDialog
        open={Boolean(updating)}
        onOpenChange={(open) => !open && setUpdating(null)}
        tone={number ? 'primary' : 'danger'}
        title={t(warn ? 'confirmTitle' : number ? 'updateTitle' : 'clearTitle')}
        description={
          <>
            {number
              ? t('updateBody', { name: updating?.name ?? '', phone: number })
              : t('clearBody', { name: updating?.name ?? '' })}
            {warn || updating?.inActiveShare ? <span role="alert"> {t('live')}</span> : null}
          </>
        }
        confirmLabel={t(number ? 'update' : 'clear')}
        onConfirm={() => refresh.mutateAsync()}
      />
    </div>
  );
}
