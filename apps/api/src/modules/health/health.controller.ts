import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Db } from '@wp/db';
import type { Response } from 'express';
import type { Redis } from 'ioredis';
import { Public } from '../../access/decorators.js';
import { DB, REDIS } from '../../infra/tokens.js';

const probe = async (check: Promise<unknown>): Promise<'ok' | 'down'> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), 2_000);
  });
  try {
    await Promise.race([check, timeout]);
    return 'ok';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
};

@Controller('health')
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Public()
  @Get()
  async health(@Res({ passthrough: true }) response: Response) {
    const [db, redis] = await Promise.all([
      probe(this.db.$queryRaw`SELECT 1`),
      probe(this.redis.ping()),
    ]);
    const healthy = db === 'ok' && redis === 'ok';
    if (!healthy) response.status(503);
    return { status: healthy ? 'ok' : 'degraded', checks: { db, redis } };
  }
}
