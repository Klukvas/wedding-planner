import { Redis } from 'ioredis';

/** BullMQ requires maxRetriesPerRequest=null on blocking connections; requests fail fast. */
export function createRedis(url: string, purpose: 'commands' | 'worker'): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: purpose === 'worker' ? null : 2,
    enableReadyCheck: true,
  });
}
