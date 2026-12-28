import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/lib/api/client.js';
import { creationAttempt } from '../src/components/timeline/creation.js';
import {
  dayPlanReader,
  uncertainResult,
  revisionKey,
  planExportsKey,
  guestSnapshot,
  forgetContact,
  dayPlanWrite,
  forgetShareUrl,
  refreshDayPlan,
  refreshAfterGuestErasure,
  refreshEvents,
} from '../src/lib/query/day-plan.js';

vi.mock('../src/lib/api/client.js', async () => ({
  ...(await vi.importActual('../src/lib/api/error.js')),
  api: vi.fn(),
}));

for (const source of ['vendor', 'guest'] as const) {
  it.each(['read', 'write'])(
    'drops the entire wedding plan on a refused ' + source + ' %s even if the next read fails',
    async (operation) => {
      const client = new QueryClient();
      const contacts = ['day-contacts', 'w'];
      const picker = [...contacts, source];
      const other = ['day-contacts', 'other', source];
      const keys = [
        contacts,
        picker,
        ['timeline', 'w'],
        ['timeline-shares', 'w'],
        ['events', 'w', 'day-plan'],
        ['exports', 'w', 'day-plan'],
      ];
      for (const key of keys) client.setQueryData(key, 'private');
      client.setQueryData(other, ['unaffected']);
      const observer = new QueryObserver(client, {
        queryKey: contacts,
        staleTime: Infinity,
        retry: false,
        queryFn: dayPlanReader('/contacts'),
      });
      const stop = observer.subscribe(() => {});
      try {
        vi.mocked(api)
          .mockRejectedValueOnce(new ApiError('forbidden', 403))
          .mockRejectedValueOnce(new ApiError('rate_limited', 429))
          .mockRejectedValueOnce(new ApiError('internal_error', 500));
        const request =
          operation === 'read'
            ? client.fetchQuery({
                queryKey: picker,
                queryFn: dayPlanReader('/sources'),
                retry: false,
              })
            : dayPlanWrite(client, 'w', '/contacts', { method: 'POST' });
        await expect(request).rejects.toMatchObject({ status: 403 });
        expect(client.getQueryData(revisionKey('w'))).toBe(1);
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().error).toMatchObject({ status: 429 }),
        );
        expect((await observer.refetch()).error).toMatchObject({ status: 500 });
        for (const key of keys) expect(client.getQueryData(key) ?? null).toBeNull();
        expect(client.getQueryData(other)).toEqual(['unaffected']);
      } finally {
        stop();
        client.clear();
      }
    },
  );
}

it.each(['forbidden', 'feature_unavailable', 'read_only'] as const)(
  'clears active and inactive data before refreshing capabilities after %s',
  async (code) => {
    const client = new QueryClient();
    const keys = [
      ['timeline', 'w'],
      ['timeline-shares', 'w'],
      ['timeline-shares', 'w', 'preview'],
      ['day-contacts', 'w'],
      ['day-contacts', 'w', 'vendor'],
      ['day-contacts', 'w', 'guest'],
    ];
    for (const key of keys) client.setQueryData(key, 'private');
    const read = vi.fn(async () => {
      expect(client.getQueryData(keys[0]!)).toBeNull();
      throw new ApiError('internal_error', 500);
    });
    const observer = new QueryObserver(client, {
      queryKey: keys[0]!,
      staleTime: Infinity,
      retry: false,
      queryFn: read,
    });
    const stop = observer.subscribe(() => {});
    try {
      vi.mocked(api).mockRejectedValueOnce(new ApiError(code, 403));
      await expect(dayPlanWrite(client, 'w', '/shares', { method: 'POST' })).rejects.toMatchObject({
        status: 403,
      });
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().error).toMatchObject({ status: 500 }),
      );
      expect(read).toHaveBeenCalledOnce();
      for (const key of keys) expect(client.getQueryData(key) ?? null).toBeNull();
    } finally {
      stop();
      client.clear();
    }
  },
);

it('refreshes capabilities when a source read reports a downgrade', async () => {
  const client = new QueryClient();
  const key = ['day-contacts', 'w'];
  client.setQueryData(key, { canWrite: true, contacts: [{ vendorId: 'v' }] });
  const read = vi.fn(async () => ({ canWrite: false, contacts: [] }));
  const observer = new QueryObserver(client, { queryKey: key, queryFn: read, staleTime: Infinity });
  const stop = observer.subscribe(() => {});
  try {
    vi.mocked(api).mockRejectedValueOnce(new ApiError('read_only', 403));
    await expect(
      client.fetchQuery({
        queryKey: [...key, 'vendor'],
        queryFn: dayPlanReader('/sources'),
        retry: false,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await vi.waitFor(() =>
      expect(client.getQueryData(key)).toEqual({ canWrite: false, contacts: [] }),
    );
    expect(read).toHaveBeenCalledOnce();
  } finally {
    stop();
    client.clear();
  }
});

it('cancels an observed vendor read when a refresh is refused', async () => {
  const client = new QueryClient();
  const key = ['day-contacts', 'w', 'vendor'];
  client.setQueryData(key, ['private']);
  let release!: () => void;
  const late = new Promise<string[]>((resolve) => {
    release = () => resolve(['late']);
  });
  const observer = new QueryObserver(client, { queryKey: key, queryFn: () => late });
  const stop = observer.subscribe(() => {});
  try {
    expect(observer.getCurrentResult().isFetching).toBe(true);
    vi.mocked(api).mockRejectedValueOnce(new ApiError('forbidden', 403));
    await expect(
      dayPlanWrite(client, 'w', '/refresh-vendor-phone', { method: 'POST' }),
    ).rejects.toMatchObject({ status: 403 });
    release();
    await late;
    expect(observer.getCurrentResult().data).toBeNull();
  } finally {
    stop();
    client.clear();
  }
});

it.each([403, 404])(
  'isolates an exports refusal (%i) from the plan and its drafts',
  async (status) => {
    const client = new QueryClient();
    const keys = ['timeline', 'timeline-shares', 'day-contacts'];
    for (const key of keys) client.setQueryData([key, 'w'], 'available');
    const queryKey = planExportsKey('w');
    client.setQueryData(queryKey, 'private');
    vi.mocked(api).mockRejectedValueOnce(new ApiError('forbidden', status));
    await expect(
      client.fetchQuery({ queryKey, queryFn: dayPlanReader('/exports'), retry: false }),
    ).rejects.toMatchObject({ status });
    expect(client.getQueryData(queryKey)).toBeNull();
    expect(client.getQueryData(revisionKey('w'))).toBeUndefined();
    for (const key of keys) expect(client.getQueryData([key, 'w'])).toBe('available');
    client.clear();
  },
);

it('evicts inactive guest data and reloads active lists after permanent erasure', async () => {
  const client = new QueryClient();
  const keys = [
    'guests',
    'feed',
    'feed-head',
    'send',
    'exports',
    'privacy',
    'day-contacts',
    'timeline',
    'timeline-shares',
  ];
  const stops = keys.map((key) => {
    const queryKey = [key, 'w'];
    client.setQueryData(queryKey, 'old');
    client.setQueryData([...queryKey, 'inactive'], 'private');
    client.setQueryData([key, 'other'], 'unchanged');
    return new QueryObserver(client, {
      queryKey,
      queryFn: async () => 'fresh',
      staleTime: Infinity,
    }).subscribe(() => {});
  });
  try {
    await refreshAfterGuestErasure(client, 'w');
    for (const key of keys) {
      expect(client.getQueryData([key, 'w'])).toBe('fresh');
      expect(client.getQueryState([key, 'w', 'inactive'])).toBeUndefined();
      expect(client.getQueryData([key, 'other'])).toBe('unchanged');
    }
  } finally {
    stops.forEach((stop) => stop());
    client.clear();
  }
});

for (const key of ['timeline', 'timeline-shares', 'day-contacts']) {
  it.each([400, 401, 403, 404])(
    `drops cached ${key} on %i and never restores it on a later outage`,
    async (status) => {
      const client = new QueryClient();
      const queryKey = [key, 'w'];
      const read = () =>
        client.fetchQuery({ queryKey, queryFn: dayPlanReader('/test'), retry: false });
      client.setQueryData(queryKey, 'private');
      vi.mocked(api)
        .mockRejectedValueOnce(new ApiError('network', 0))
        .mockRejectedValueOnce(new ApiError('rate_limited', 429))
        .mockRejectedValueOnce(new ApiError('forbidden', status))
        .mockRejectedValueOnce(new ApiError('internal_error', 503));
      await expect(read()).rejects.toMatchObject({ status: 0 });
      expect(client.getQueryData(queryKey)).toBe('private');
      await expect(read()).rejects.toMatchObject({ status: 429 });
      expect(client.getQueryData(queryKey)).toBe('private');
      await expect(read()).rejects.toMatchObject({ status });
      expect(client.getQueryData(queryKey)).toBeNull();
      await expect(read()).rejects.toMatchObject({ status: 503 });
      expect(client.getQueryData(queryKey)).toBeNull();
      client.clear();
    },
  );
}

it('invalidates event dates and drops cached share expiry and contact warnings together', async () => {
  const client = new QueryClient();
  for (const key of ['events', 'timeline', 'timeline-shares', 'day-contacts']) {
    client.setQueryData([key, 'w'], 'old');
  }
  await refreshEvents(client, 'w');
  expect(client.getQueryState(['events', 'w'])?.isInvalidated).toBe(true);
  for (const key of ['timeline', 'timeline-shares', 'day-contacts']) {
    expect(client.getQueryData([key, 'w'])).toBeUndefined();
  }
  client.clear();
});

it('keeps a creation id across retries and replaces it for edited content or a new dialog', () => {
  const requestId = creationAttempt();
  const draft = { role: 'host', contactIds: ['a'] };
  const id = requestId(draft);
  expect(requestId({ ...draft })).toBe(id);
  const pair = requestId({ ...draft, contactIds: ['a', 'b'] });
  expect(pair).not.toBe(id);
  expect(requestId({ ...draft, contactIds: ['b', 'a'] })).toBe(pair);
  expect(requestId({ ...draft, contactIds: ['b'] })).not.toBe(pair);
  expect(requestId(draft)).toBe(id);
  const blocks = ['timeline', 'contacts'];
  const link = requestId({ ...draft, blocks });
  expect(link).not.toBe(id);
  const changed = requestId({ ...draft, blocks: ['contacts'] });
  expect(changed).not.toBe(link);
  expect(requestId({ blocks: ['contacts', 'timeline'], ...draft })).toBe(link);
  expect(blocks).toEqual(['timeline', 'contacts']);
  expect(creationAttempt()(draft)).not.toBe(id);
  for (const status of [0, 201, 408, 500, 503]) {
    expect(uncertainResult(new ApiError('internal_error', status))).toBe(true);
  }
  expect(uncertainResult(new ApiError('stale_version', 409))).toBe(false);
});

it('removes active contact data and revoked URLs before revalidation even if the reads fail', async () => {
  const client = new QueryClient();
  const contact = { id: 'erase', name: 'Private' };
  const keys = ['day-contacts', 'timeline', 'timeline-shares'];
  client.setQueryData([keys[0], 'w'], { contacts: [contact, { id: 'keep' }] });
  client.setQueryData([keys[1], 'w'], { events: [{ items: [{ responsibleContact: contact }] }] });
  client.setQueryData([keys[2], 'w'], [{ id: 's', status: 'active', url: 'private' }]);
  const observers = keys.map(
    (key) =>
      new QueryObserver(client, {
        queryKey: [key, 'w'],
        staleTime: Infinity,
        retry: false,
        queryFn: async () => {
          throw new ApiError('network', 0);
        },
      }),
  );
  const stops = observers.map((observer) => observer.subscribe(() => {}));
  const check = () => {
    expect(client.getQueryData([keys[0], 'w'])).toEqual({ contacts: [{ id: 'keep' }] });
    expect(client.getQueryData([keys[1], 'w'])).toEqual({
      events: [{ items: [{ responsibleContact: null }] }],
    });
    expect(client.getQueryData([keys[2], 'w'])).toMatchObject([
      { id: 's', status: 'revoked', url: null },
    ]);
  };
  try {
    forgetContact(client, 'w', 'erase');
    forgetShareUrl(client, 'w', 's');
    check();
    await refreshDayPlan(client, 'w');
    expect(observers.every((observer) => observer.getCurrentResult().isError)).toBe(true);
    check();
  } finally {
    stops.forEach((stop) => stop());
    client.clear();
  }
});

it.each(['day-contacts', 'timeline', 'timeline-shares'])(
  'a refused %s read clears all three lists and cancels late responses for this wedding only',
  async (resource) => {
    const client = new QueryClient();
    const keys = ['day-contacts', 'timeline', 'timeline-shares'];
    const sibling = keys.find((key) => key !== resource)!;
    for (const key of keys) {
      client.setQueryData([key, 'w'], 'private');
      client.setQueryData([key, 'other'], 'unchanged');
    }
    let release!: () => void;
    const late = client
      .fetchQuery({
        queryKey: [sibling, 'w'],
        queryFn: () =>
          new Promise<string>((resolve) => {
            release = () => resolve('late');
          }),
      })
      .catch(() => undefined);
    vi.mocked(api).mockRejectedValueOnce(new ApiError('forbidden', 403));
    await expect(
      client.fetchQuery({
        queryKey: [resource, 'w'],
        queryFn: dayPlanReader('/test'),
        retry: false,
      }),
    ).rejects.toMatchObject({ status: 403 });
    release();
    await late;
    for (const key of keys) {
      expect(client.getQueryData([key, 'w']) ?? null).toBeNull();
      expect(client.getQueryData([key, 'other'])).toBe('unchanged');
    }
    client.clear();
  },
);

it.each([403, 404])(
  'reloads a refused collection once and stops on a persistent %i',
  async (status) => {
    const client = new QueryClient();
    const key = ['day-contacts', 'w'];
    const read = vi.fn(dayPlanReader('/contacts'));
    vi.mocked(api)
      .mockRejectedValueOnce(new ApiError('not_found', status))
      .mockRejectedValueOnce(new ApiError('not_found', status));
    const observer = new QueryObserver(client, { queryKey: key, queryFn: read, retry: false });
    const stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(client.getQueryData(revisionKey('w'))).toBe(2));
      expect(read).toHaveBeenCalledTimes(2);
      expect(client.getQueryData(key)).toBeNull();
    } finally {
      stop();
      client.clear();
    }
  },
);

it('does not repopulate guest, feed or send queries from history after hard erasure', async () => {
  const client = new QueryClient();
  const initial = { households: ['erased'] };
  await refreshAfterGuestErasure(client, 'w');
  for (const key of [
    ['guests', 'w', 'list'],
    ['send', 'w', 'board'],
    ['send', 'w', 'reminders'],
    ['feed', 'w'],
  ]) {
    const queryFn = vi
      .fn(async () => ({ households: ['fresh'] }))
      .mockRejectedValueOnce(new ApiError('network', 0));
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn,
      retry: false,
      staleTime: 30000,
      ...guestSnapshot(client, 'w', initial),
    });
    expect(observer.getCurrentResult().isPending).toBe(true);
    expect(observer.getCurrentResult().data).toBeUndefined();
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
    expect(observer.getCurrentResult().data).toBeUndefined();
    await observer.refetch();
    expect(observer.getCurrentResult().data).toEqual({ households: ['fresh'] });
    expect(queryFn).toHaveBeenCalledTimes(2);
    stop();
  }
  expect(guestSnapshot(client, 'other', initial).initialData).toBe(initial);
  client.clear();
});
