import type { QueryClient, QueryFunctionContext, QueryKey } from '@tanstack/react-query';
import type { DayContactListDto } from '@wp/core/contracts/day-contacts';
import type { ExportListDto } from '@wp/core/contracts/print';
import type { TimelineDto, TimelineShareDto } from '@wp/core/contracts/timeline';
import { api, ApiError, type ApiOptions } from '../api/client';

const dayPlanKeys = ['day-contacts', 'timeline', 'timeline-shares'];

export const planEventsKey = (id: string) => ['events', id, 'day-plan'];
export const planExportsKey = (id: string) => ['exports', id, 'day-plan'];
const recovering = new WeakMap<QueryClient, Set<string>>();

export const revisionKey = (id: string) => ['day-plan-revision', id];

export type ContactList = DayContactListDto & { deletionUnknown?: boolean };
export type Share = TimelineShareDto & { revocationUnknown?: boolean };

function refuseDayPlan(client: QueryClient, weddingId: string, reading?: QueryKey) {
  const match = (key: QueryKey) =>
    key[1] === weddingId &&
    typeof key[0] === 'string' &&
    (dayPlanKeys.includes(key[0]) || key[2] === 'day-plan');
  const queries = client.getQueryCache().findAll({ predicate: (q) => match(q.queryKey) });
  // Cancel before clearing. Let the refusing request finish with its own error.
  for (const { queryKey } of queries) {
    if (queryKey !== reading) void client.cancelQueries({ queryKey, exact: true });
  }
  for (const query of queries) {
    if (query.getObserversCount() || query.queryKey === reading)
      client.setQueryData(query.queryKey, null);
    else client.removeQueries({ queryKey: query.queryKey, exact: true });
  }
  // Mutation variables can include drafts and optimistic reorder snapshots.
  const mutations = client.getMutationCache();
  for (const mutation of mutations.getAll()) {
    const key = mutation.options.mutationKey;
    if (key && match(key)) mutations.remove(mutation);
  }
  // Also discard local drafts, even if React batches the reset with a fast new answer.
  client.setQueryData<number>(revisionKey(weddingId), (n) => (n ?? 0) + 1);

  const pending = recovering.get(client) ?? new Set<string>();
  if (pending.has(weddingId)) return;
  recovering.set(client, pending);
  pending.add(weddingId);
  // Start after the failed fetch settles. A second refusal must not start a retry loop.
  setTimeout(() => {
    void client
      .refetchQueries({
        type: 'active',
        predicate: (q) =>
          match(q.queryKey) && (q.queryKey.length === 2 || q.queryKey[2] === 'day-plan'),
      })
      .finally(() => pending.delete(weddingId));
  }, 0);
}

export function dayPlanReader<T>(path: string) {
  return async ({ client, queryKey, signal }: QueryFunctionContext): Promise<T | null> => {
    try {
      return await api<T>(path, { signal });
    } catch (error) {
      const weddingId = queryKey[1];
      if (!signal.aborted && typeof weddingId === 'string' && error instanceof ApiError) {
        if (
          error.status === 401 ||
          (queryKey[0] !== 'exports' && [403, 404].includes(error.status))
        )
          refuseDayPlan(client, weddingId, queryKey);
        else if (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status))
          client.setQueryData(queryKey, null);
      }
      throw error;
    }
  };
}

export function uncertainResult(error: unknown) {
  return (
    !(error instanceof ApiError) ||
    error.status < 400 ||
    error.status === 408 ||
    error.status >= 500
  );
}

export async function dayPlanWrite<T = void>(
  client: QueryClient,
  weddingId: string,
  path: string,
  options: ApiOptions,
  removal?: { contactId: string } | { shareId: string },
) {
  try {
    return await api<T>(path, options);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 401 || status === 403) {
      refuseDayPlan(client, weddingId);
    } else if (status === 404 || status === 409 || uncertainResult(error)) {
      if (removal && status !== 409) {
        if ('contactId' in removal) forgetContact(client, weddingId, removal.contactId, true);
        else forgetShareUrl(client, weddingId, removal.shareId, true);
      }
      // A write 404 can refer to a choice. The collection reads establish wedding access.
      if (status === 404) await refreshEvents(client, weddingId);
      else await refreshDayPlan(client, weddingId);
      if (path.endsWith('/exports'))
        await client.invalidateQueries({ queryKey: ['exports', weddingId] });
    }
    throw error;
  }
}

export async function refreshEvents(client: QueryClient, weddingId: string) {
  await Promise.all([
    client.invalidateQueries({ queryKey: ['events', weddingId] }),
    refreshDayPlan(client, weddingId),
  ]);
}

export function refreshDayPlan(client: QueryClient, weddingId: string) {
  return refreshWeddingQueries(client, weddingId, dayPlanKeys);
}

const erased = new WeakMap<QueryClient, Set<string>>();

// Browser history may carry a server snapshot from before erasure, even after cache eviction.
export function guestSnapshot<T>(client: QueryClient, weddingId: string, initial: T) {
  return {
    initialData: erased.get(client)?.has(weddingId) ? undefined : initial,
    initialDataUpdatedAt: 0,
    refetchOnMount: 'always' as const,
  };
}

export async function refreshAfterGuestErasure(
  client: QueryClient,
  weddingId: string,
  error?: unknown,
) {
  if (error instanceof ApiError && error.status !== 404 && !uncertainResult(error)) return;
  const weddings = erased.get(client) ?? new Set<string>();
  weddings.add(weddingId);
  erased.set(client, weddings);
  const keys = ['privacy', 'guests', 'send', 'feed', 'feed-head', 'exports', ...dayPlanKeys];
  const predicate = ({ queryKey }: { queryKey: QueryKey }) =>
    queryKey[1] === weddingId && keys.includes(String(queryKey[0]));
  // Evict all copies before a search or another active list can start reading again.
  void client.cancelQueries({ predicate });
  client.removeQueries({ predicate, type: 'inactive' });
  for (const query of client.getQueryCache().findAll({ predicate })) {
    if (query.queryKey.length === 2) {
      // Settings and print always render their server-provided capabilities.
      if (query.queryKey[0] === 'privacy') continue;
      if (query.queryKey[0] === 'exports') {
        client.setQueryData<ExportListDto>(
          query.queryKey,
          (list) => list && { ...list, exports: [] },
        );
        continue;
      }
    }
    query.setState({ data: undefined, dataUpdatedAt: 0, status: 'pending', error: null });
  }
  await client.invalidateQueries({ predicate });
}

async function refreshWeddingQueries(client: QueryClient, weddingId: string, keys: string[]) {
  await Promise.all(
    keys.map((key) => {
      const queryKey = [key, weddingId];
      // An erased name or number must not reappear while a closed tab loads again.
      client.removeQueries({ queryKey, type: 'inactive' });
      return client.invalidateQueries({ queryKey });
    }),
  );
}

export function forgetContact(client: QueryClient, weddingId: string, id: string, unknown = false) {
  const contacts = ['day-contacts', weddingId];
  const timeline = ['timeline', weddingId];
  // Cancel older reads first so a cancelled refetch cannot restore its previous snapshot.
  void client.cancelQueries({ queryKey: contacts, exact: true });
  void client.cancelQueries({ queryKey: timeline });
  client.setQueryData<ContactList | null>(
    contacts,
    (list) =>
      list && {
        ...list,
        ...(unknown && { deletionUnknown: true }),
        contacts: list.contacts.filter((contact) => contact.id !== id),
      },
  );
  client.setQueryData<TimelineDto | null>(
    timeline,
    (plan) =>
      plan && {
        ...plan,
        events: plan.events.map((event) => ({
          ...event,
          items: event.items.map((item) =>
            item.responsibleContact?.id === id ? { ...item, responsibleContact: null } : item,
          ),
        })),
      },
  );
}

export function forgetShareUrl(
  client: QueryClient,
  weddingId: string,
  id: string,
  unknown = false,
) {
  const queryKey = ['timeline-shares', weddingId];
  void client.cancelQueries({ queryKey });
  client.setQueryData<Share[] | null>(
    queryKey,
    (shares) =>
      shares &&
      shares.map((share) =>
        share.id === id
          ? unknown
            ? { ...share, url: null, revocationUnknown: true }
            : { ...share, status: 'revoked', revokedAt: new Date().toISOString(), url: null }
          : share,
      ),
  );
}

export function rememberShare(client: QueryClient, weddingId: string, link: TimelineShareDto) {
  const queryKey = ['timeline-shares', weddingId];
  void client.cancelQueries({ queryKey });
  client.setQueryData<Share[] | null>(
    queryKey,
    (shares) => shares && [link, ...shares.filter((s) => s.id !== link.id)],
  );
}
