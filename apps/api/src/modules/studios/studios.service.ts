import { Inject, Injectable } from '@nestjs/common';
import type { createStudioSchema, StudioDto } from '@wp/core/contracts/studio';
import type { Db, User } from '@wp/db';
import type { z } from 'zod';
import type { StudioContext } from '../../access/types.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { DB } from '../../infra/tokens.js';

@Injectable()
export class StudiosService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
  ) {}

  async create(user: User, input: z.output<typeof createStudioSchema>): Promise<StudioDto> {
    const studio = await this.db.$transaction(async (tx) => {
      const created = await tx.studio.create({
        data: {
          ...input,
          locale: user.locale,
          contactEmail: user.email,
          members: { create: { userId: user.id, role: 'owner' } },
        },
      });
      await this.activity.record(
        {
          studioId: created.id,
          actor: { type: 'user', userId: user.id, label: user.name },
          action: 'studio.created',
          entityType: 'studio',
          entityId: created.id,
        },
        tx,
      );
      return created;
    });
    return {
      id: studio.id,
      name: studio.name,
      isVenue: studio.isVenue,
      subdomain: studio.subdomain,
      role: 'owner',
      subscriptionActive: false,
    };
  }

  async get(context: StudioContext): Promise<StudioDto> {
    const studio = await this.db.studio.findUniqueOrThrow({ where: { id: context.studioId } });
    return {
      id: studio.id,
      name: studio.name,
      isVenue: studio.isVenue,
      subdomain: studio.subdomain,
      role: context.role,
      subscriptionActive: context.subscriptionActive,
    };
  }
}
