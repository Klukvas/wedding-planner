'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { EventListDto } from '@wp/core/contracts/events';
import type { DietaryListDto, GuestListDto, HouseholdDto } from '@wp/core/contracts/guests';
import { useCallback } from 'react';
import { api } from '@/lib/api/client';
import { guestSnapshot } from '@/lib/query/day-plan';

export const guestKeys = {
  all: (weddingId: string) => ['guests', weddingId] as const,
  list: (weddingId: string) => ['guests', weddingId, 'list'] as const,
  deleted: (weddingId: string) => ['guests', weddingId, 'deleted'] as const,
  dietary: (weddingId: string) => ['guests', weddingId, 'dietary'] as const,
};

export const weddingPath = (weddingId: string) => `/weddings/${weddingId}`;

export function useGuestList(weddingId: string, initial: GuestListDto) {
  return useQuery({
    queryKey: guestKeys.list(weddingId),
    queryFn: ({ signal }) => api<GuestListDto>(`${weddingPath(weddingId)}/guests`, { signal }),
    ...guestSnapshot(useQueryClient(), weddingId, initial),
    // Partners edit the same list.
    refetchOnWindowFocus: true,
  });
}

export function useDeletedGuests(weddingId: string, enabled: boolean) {
  return useQuery({
    queryKey: guestKeys.deleted(weddingId),
    queryFn: ({ signal }) =>
      api<GuestListDto>(`${weddingPath(weddingId)}/guests?deleted=true`, { signal }),
    enabled,
  });
}

export function useEvents(weddingId: string, initial: EventListDto) {
  return useQuery({
    queryKey: ['events', weddingId],
    queryFn: ({ signal }) => api<EventListDto>(`${weddingPath(weddingId)}/events`, { signal }),
    initialData: initial,
  });
}

export function useDietary(weddingId: string, enabled: boolean) {
  return useQuery({
    queryKey: guestKeys.dietary(weddingId),
    queryFn: ({ signal }) => api<DietaryListDto>(`${weddingPath(weddingId)}/dietary`, { signal }),
    enabled,
  });
}

/** Puts a household the server just returned into the list, then reads counters again. */
export function useStoreHousehold(weddingId: string) {
  const client = useQueryClient();
  return useCallback(
    (household: HouseholdDto) => {
      client.setQueryData<GuestListDto>(guestKeys.list(weddingId), (list) => {
        if (!list) return list;
        const known = list.households.some((h) => h.id === household.id);
        return {
          ...list,
          households: known
            ? list.households.map((h) => (h.id === household.id ? household : h))
            : [...list.households, household],
        };
      });
      void client.invalidateQueries({ queryKey: guestKeys.all(weddingId) });
    },
    [client, weddingId],
  );
}

/** The list as the server has it now, kept for the screen; null when it cannot be had. */
export function useReadGuests(weddingId: string) {
  const client = useQueryClient();
  return useCallback(async () => {
    try {
      const list = await api<GuestListDto>(`${weddingPath(weddingId)}/guests`);
      await client.cancelQueries({ queryKey: guestKeys.list(weddingId) });
      client.setQueryData(guestKeys.list(weddingId), list);
      return list;
    } catch {
      return null;
    }
  }, [client, weddingId]);
}

export function useRefreshGuests(weddingId: string) {
  const client = useQueryClient();
  return useCallback(
    () => client.invalidateQueries({ queryKey: guestKeys.all(weddingId) }),
    [client, weddingId],
  );
}
