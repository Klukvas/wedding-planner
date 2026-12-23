import { describe, expect, it } from 'vitest';
import { studiosGoing } from '../src/components/privacy/studios-going.js';

const studio = (id: string, role: 'owner' | 'member') =>
  ({ id, role, name: id }) as unknown as Parameters<typeof studiosGoing>[0][number];

describe('studios deleted with the account', () => {
  it('are the owned ones nobody else is left in', () => {
    const studios = [studio('alone', 'owner'), studio('team', 'owner'), studio('theirs', 'member')];
    expect(
      studiosGoing(studios, [{ reason: 'studio_owner', ids: ['team'] }]).map((s) => s.id),
    ).toEqual(['alone']);
  });
});
