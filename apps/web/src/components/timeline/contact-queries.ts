'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateDayContactInput,
  DayContactDto,
  UpdateDayContactInput,
} from '@wp/core/contracts/day-contacts';
import { useTranslations } from 'next-intl';
import {
  type ContactList,
  dayPlanWrite,
  dayPlanReader,
  forgetContact,
  refreshDayPlan,
} from '@/lib/query/day-plan';
import { contactRemoval, needsShareConfirmation } from './contact-model';

export const contactsPath = (id: string) => `/weddings/${id}/timeline/contacts`;

export function useContacts(weddingId: string) {
  return useQuery({
    queryKey: ['day-contacts', weddingId],
    queryFn: dayPlanReader<ContactList>(contactsPath(weddingId)),
    refetchOnMount: 'always',
  });
}

export function useSaveContact(weddingId: string, contactId?: string) {
  const client = useQueryClient();
  const path = contactsPath(weddingId);
  return useMutation({
    mutationKey: ['day-contacts', weddingId],
    mutationFn: (body: CreateDayContactInput | UpdateDayContactInput) =>
      dayPlanWrite(client, weddingId, contactId ? `${path}/${contactId}` : path, {
        method: contactId ? 'PATCH' : 'POST',
        body,
      }),
    meta: { silent: true },
    gcTime: 0,
    onSuccess: () => refreshDayPlan(client, weddingId),
  });
}

export function useRemoveContact(weddingId: string, onRemoved: () => void) {
  const client = useQueryClient();
  const t = useTranslations('timeline.contacts');
  const remove = useMutation({
    mutationKey: ['day-contacts', weddingId],
    meta: { silent: true },
    mutationFn: ({ id, query }: { id: string; query: string }) =>
      dayPlanWrite(
        client,
        weddingId,
        `${contactsPath(weddingId)}/${id}${query}`,
        {
          method: 'DELETE',
        },
        { contactId: id },
      ),
    onSuccess: (_, { id }) => {
      forgetContact(client, weddingId, id);
      void refreshDayPlan(client, weddingId);
    },
  });
  const error = needsShareConfirmation(remove.error) ? null : remove.error;
  function action(contact: DayContactDto, latest = contact) {
    const { id, version } = contact;
    const { description, query } = contactRemoval(
      version,
      latest.inActiveShare,
      remove.variables?.id === id ? remove.error : null,
      t('deleteBody', { name: latest.name }),
      t('live'),
    );
    return {
      description,
      onConfirm: async () => {
        try {
          await remove.mutateAsync({ id, query }, { onSuccess: onRemoved });
        } catch (failure) {
          if (needsShareConfirmation(failure)) throw failure;
        }
      },
    };
  }
  return { action, error, isPending: remove.isPending };
}
