import type { SessionContext } from '../../access/types.js';

export const userActor = ({ user }: SessionContext) =>
  ({ type: 'user', userId: user.id, label: user.name }) as const;
