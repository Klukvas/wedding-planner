import { Inject, Injectable } from '@nestjs/common';
import type {
  NotificationCategory,
  NotificationPreferencesDto,
  updatePreferencesSchema,
} from '@wp/core/contracts/notifications';
import type { Db } from '@wp/db';
import type { z } from 'zod';
import { DB } from '../../infra/tokens.js';

/** Stored as its own row; enabled (the default) means once a day. */
const DAILY = 'digest_daily';

@Injectable()
export class PreferencesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async get(userId: string): Promise<NotificationPreferencesDto> {
    const rows = await this.db.notificationPreference.findMany({ where: { userId } });
    const on = (category: string) => rows.find((r) => r.category === category)?.enabled ?? true;
    return {
      all: on('all'),
      digest: on('digest'),
      digestFrequency: on(DAILY) ? 'daily' : 'few_hours',
      deadline: on('deadline'),
      payments: on('payments'),
    };
  }

  async set(userId: string, category: string, enabled: boolean): Promise<void> {
    await this.db.notificationPreference.upsert({
      where: { userId_category: { userId, category } },
      create: { userId, category, enabled },
      update: { enabled },
    });
  }

  async update(
    userId: string,
    input: z.output<typeof updatePreferencesSchema>,
  ): Promise<NotificationPreferencesDto> {
    const { digestFrequency, ...switches } = input;
    for (const [category, enabled] of Object.entries(switches)) {
      await this.set(userId, category, enabled);
    }
    if (digestFrequency) await this.set(userId, DAILY, digestFrequency === 'daily');
    return this.get(userId);
  }

  async allows(userId: string, category: NotificationCategory): Promise<boolean> {
    const muted = await this.db.notificationPreference.count({
      where: { userId, category: { in: [category, 'all'] }, enabled: false },
    });
    return muted === 0;
  }
}
