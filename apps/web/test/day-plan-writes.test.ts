import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/lib/api/client.js';
import {
  dayPlanReader,
  dayPlanWrite,
  planEventsKey,
  refreshAfterGuestErasure,
  revisionKey,
} from '../src/lib/query/day-plan.js';
import { missingChoice } from '../src/components/timeline/contact-model.js';

vi.mock('../src/lib/api/client.js', async () => ({
  ...(await vi.importActual('../src/lib/api/error.js')),
  api: vi.fn(),
}));

it.each([0, 404, 408, 503, 409])(
  'handles an erasure reply (%i) before reading any list',
  async (status) => {
    const client = new QueryClient();
    const keys = [
      'guests',
      'send',
      'exports',
      'privacy',
      'day-contacts',
      'timeline',
      'timeline-shares',
    ];
    for (const key of keys) client.setQueryData([key, 'w'], 'old');
    const snapshot = () => keys.map((key) => client.getQueryData([key, 'w']));
    const read = vi.fn(async () => [...snapshot(), client.getQueryData(queryKey)]);
    const queryKey = ['privacy', 'w', 'guests', 'search'];
    client.setQueryData(queryKey, ['private']);
    const stop = new QueryObserver(client, {
      queryKey,
      queryFn: read,
      staleTime: Infinity,
    }).subscribe(() => {});
    try {
      const error = new ApiError(
        status === 409 ? 'confirmation_required' : 'internal_error',
        status,
      );
      await refreshAfterGuestErasure(client, 'w', error);
      if (status === 409) {
        expect(read).not.toHaveBeenCalled();
        expect(snapshot()).toEqual(keys.map(() => 'old'));
      } else {
        expect(read).toHaveBeenCalledOnce();
        expect(client.getQueryData(queryKey)).toEqual([...keys.map(() => undefined), undefined]);
      }
    } finally {
      stop();
      client.clear();
    }
  },
);

for (const status of [0, 404, 500]) {
  it.each(['contact', 'share'])(
    'hides an uncertain %s removal (' + status + ') through an outage until a successful read',
    async (resource) => {
      const client = new QueryClient();
      const contact = resource === 'contact';
      const queryKey = [contact ? 'day-contacts' : 'timeline-shares', 'w'];
      const old = contact
        ? { contacts: [{ id: 'one', phoneE164: 'private' }, { id: 'keep' }] }
        : [{ id: 'one', url: 'private', status: 'active' }, { id: 'keep' }];
      client.setQueryData(queryKey, old);
      const observer = new QueryObserver(client, {
        queryKey,
        queryFn: dayPlanReader('/list'),
        staleTime: Infinity,
        retry: false,
      });
      const stop = observer.subscribe(() => {});
      try {
        vi.mocked(api)
          .mockRejectedValueOnce(new ApiError('network', status))
          .mockRejectedValueOnce(new ApiError('internal_error', 500))
          .mockResolvedValueOnce(old);
        await expect(
          dayPlanWrite(
            client,
            'w',
            '/delete',
            { method: 'DELETE' },
            contact ? { contactId: 'one' } : { shareId: 'one' },
          ),
        ).rejects.toMatchObject({ status });
        expect(observer.getCurrentResult().isError).toBe(true);
        expect(JSON.stringify(observer.getCurrentResult().data)).not.toContain('private');
        expect(observer.getCurrentResult().data).toMatchObject(
          contact
            ? { contacts: [{ id: 'keep' }], deletionUnknown: true }
            : [{ id: 'one', url: null, revocationUnknown: true }, { id: 'keep' }],
        );
        await observer.refetch();
        expect(observer.getCurrentResult().data).toEqual(old);
      } finally {
        stop();
        client.clear();
      }
    },
  );
}

it.each([0, 404, 409, 503])(
  'reloads lists on a failed save (%i), checking both choices on 404',
  async (status) => {
    const client = new QueryClient();
    const keys = [
      ['day-contacts', 'w'],
      planEventsKey('w'),
      ['timeline', 'w'],
      ['timeline-shares', 'w'],
    ];
    const reads = keys.map(() => vi.fn(async () => [{ id: 'keep' }]));
    const stops = keys.map((queryKey, i) => {
      client.setQueryData(queryKey, [{ id: 'gone' }]);
      return new QueryObserver(client, {
        queryKey,
        queryFn: reads[i]!,
        staleTime: Infinity,
      }).subscribe(() => {});
    });
    try {
      vi.mocked(api).mockRejectedValueOnce(new ApiError('not_found', status));
      await expect(dayPlanWrite(client, 'w', '/items', { method: 'PATCH' })).rejects.toMatchObject({
        status,
      });
      for (const [i, key] of keys.entries()) {
        if (key[0] === 'events' && status !== 404) continue;
        expect(reads[i]).toHaveBeenCalledOnce();
        const choices = client.getQueryData<{ id: string }[]>(key);
        expect(missingChoice('gone', choices)).toBe(true);
        expect(missingChoice('keep', choices)).toBe(false);
      }
      expect(client.getQueryData(revisionKey('w'))).toBeUndefined();
    } finally {
      stops.forEach((stop) => stop());
      client.clear();
    }
  },
);

it('drops the draft and cached plan when a write 404 is confirmed by a wedding collection 404', async () => {
  const client = new QueryClient();
  const queryKey = ['day-contacts', 'w'];
  client.setQueryData(queryKey, 'private');
  const stop = new QueryObserver(client, {
    queryKey,
    queryFn: dayPlanReader('/contacts'),
    staleTime: Infinity,
    retry: false,
  }).subscribe(() => {});
  try {
    vi.mocked(api)
      .mockRejectedValueOnce(new ApiError('not_found', 404))
      .mockRejectedValueOnce(new ApiError('not_found', 404));
    await expect(
      dayPlanWrite(client, 'w', '/shares/preview', { method: 'POST' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(client.getQueryData(revisionKey('w'))).toBe(1);
    expect(client.getQueryData(queryKey)).toBeNull();
  } finally {
    stop();
    client.clear();
  }
});

it('removes cached drafts and optimistic snapshots on preview refusal for this wedding only', async () => {
  const client = new QueryClient();
  for (const id of ['w', 'other']) {
    const mutation = new MutationObserver(client, {
      mutationKey: ['timeline', id],
      onMutate: () => ({ previous: 'private' }),
      mutationFn: async (note: string) => note,
    });
    await mutation.mutate('draft');
  }
  vi.mocked(api).mockRejectedValueOnce(new ApiError('forbidden', 403));
  await expect(
    dayPlanWrite(client, 'w', '/shares/preview', { method: 'POST' }),
  ).rejects.toMatchObject({ status: 403 });
  expect(
    client
      .getMutationCache()
      .getAll()
      .map((m) => m.options.mutationKey),
  ).toEqual([['timeline', 'other']]);
  client.clear();
});
