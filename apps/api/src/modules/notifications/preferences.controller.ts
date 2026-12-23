import { Controller, Get, Put } from '@nestjs/common';
import {
  updatePreferencesSchema,
  type NotificationPreferencesDto,
} from '@wp/core/contracts/notifications';
import type { z } from 'zod';
import { Authenticated, CurrentSession } from '../../access/decorators.js';
import type { SessionContext } from '../../access/types.js';
import { ZodBody } from '../../common/zod.js';
import { PreferencesService } from './preferences.service.js';

@Controller('notifications/preferences')
export class PreferencesController {
  constructor(private readonly preferences: PreferencesService) {}

  @Authenticated()
  @Get()
  get(@CurrentSession() { user }: SessionContext): Promise<NotificationPreferencesDto> {
    return this.preferences.get(user.id);
  }

  @Authenticated()
  @Put()
  update(
    @CurrentSession() { user }: SessionContext,
    @ZodBody(updatePreferencesSchema) body: z.output<typeof updatePreferencesSchema>,
  ): Promise<NotificationPreferencesDto> {
    return this.preferences.update(user.id, body);
  }
}
