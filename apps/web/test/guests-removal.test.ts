import { QueryClient } from '@tanstack/react-query';
import type { GuestListDto } from '@wp/core/contracts/guests';
import { describe, expect, it, vi } from 'vitest';
import { deleteOnce, once, restoreMissing } from '../src/components/guests/removal.js';
import { ApiError } from '../src/lib/api/error.js';

const cache = { client: new QueryClient(), weddingId: 'w' };
const listOf =
  (...ids: string[]) =>
  async () =>
    ({ households: ids.map((id) => ({ id, guests: [] })) }) as unknown as GuestListDto;
const fail = (status: number) => async () => {
  throw new ApiError(status ? 'internal_error' : 'network', status);
};

describe('a delete whose reply is bad', () => {
  it.each([0, 404, 500])('counts as done after %i when the household is gone', async (status) => {
    await expect(deleteOnce(cache, ['a'], fail(status), listOf('b'))).resolves.toBeUndefined();
  });

  it('recovers a lost bulk response and a 404 retry only when every selected guest is gone', async () => {
    const read = async () =>
      ({ households: [{ id: 'h', guests: [{ id: 'kept' }] }] }) as unknown as GuestListDto;
    await expect(deleteOnce(cache, ['a', 'b'], fail(0), read)).resolves.toBeUndefined();
    await expect(deleteOnce(cache, ['a', 'b'], fail(404), read)).resolves.toBeUndefined();
    await expect(deleteOnce(cache, ['a', 'kept'], fail(404), read)).rejects.toThrow();
  });

  it('stays a failure while the household is listed', async () => {
    await expect(deleteOnce(cache, ['a'], fail(0), listOf('a'))).rejects.toThrow('network');
  });

  it('stays a failure when the list cannot be read', async () => {
    await expect(deleteOnce(cache, ['a'], fail(0), async () => null)).rejects.toThrow('network');
  });

  it.each([0, 200, 404, 408, 500])(
    'evicts the day plan before reconciliation even when the list fails after %i',
    async (status) => {
      const keys = [
        ['day-contacts', 'w'],
        ['day-contacts', 'w', 'guest'],
        ['timeline', 'w'],
        ['timeline-shares', 'w'],
      ];
      const { client } = cache;
      for (const key of keys) client.setQueryData(key, 'removed');
      client.setQueryData(['timeline', 'other'], 'kept');
      const read = vi.fn(async () => {
        for (const key of keys) expect(client.getQueryState(key)).toBeUndefined();
        return null;
      });
      await expect(deleteOnce(cache, ['a'], fail(status), read)).rejects.toMatchObject({ status });
      expect(read).toHaveBeenCalledOnce();
      for (const key of keys) expect(client.getQueryState(key)).toBeUndefined();
      expect(client.getQueryData(['timeline', 'other'])).toBe('kept');
      client.clear();
    },
  );

  it('keeps a refusal without reading the list', async () => {
    const read = vi.fn(listOf());
    await expect(deleteOnce(cache, ['a'], fail(409), read)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('an undo whose reply is bad', () => {
  it('is not an error when the household is already back', async () => {
    await expect(restoreMissing(['a'], fail(404), listOf('a'))).resolves.toBeUndefined();
  });

  it('asks again only for those still gone', async () => {
    const send = vi.fn(async (ids: readonly string[]) => {
      if (ids.length > 1) throw new ApiError('not_found', 404);
    });
    await restoreMissing(['a', 'b'], send, listOf('a'));
    expect(send).toHaveBeenLastCalledWith(['b']);
  });

  it('looks for guests among the members of listed households', async () => {
    const list = async () =>
      ({ households: [{ id: 'a', guests: [{ id: 'g1' }] }] }) as unknown as GuestListDto;
    await expect(restoreMissing(['g1'], fail(404), list)).resolves.toBeUndefined();
    await expect(restoreMissing(['g2'], fail(404), list)).rejects.toThrow();
  });

  it('fails when nothing came back', async () => {
    await expect(restoreMissing(['a'], fail(500), listOf())).rejects.toThrow();
  });
});

it('runs a toast action once', () => {
  const run = vi.fn();
  const click = once(run);
  click();
  click();
  expect(run).toHaveBeenCalledTimes(1);
});
