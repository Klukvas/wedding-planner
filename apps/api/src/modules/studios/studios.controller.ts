import { Controller, Get, Post } from '@nestjs/common';
import { createStudioSchema, studioParamsSchema, type StudioDto } from '@wp/core/contracts/studio';
import type { z } from 'zod';
import {
  Authenticated,
  CurrentSession,
  CurrentStudio,
  StudioAccess,
} from '../../access/decorators.js';
import type { SessionContext, StudioContext } from '../../access/types.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { StudiosService } from './studios.service.js';

@Controller('studios')
export class StudiosController {
  constructor(private readonly studios: StudiosService) {}

  @Authenticated()
  @Post()
  create(
    @CurrentSession() session: SessionContext,
    @ZodBody(createStudioSchema) body: z.output<typeof createStudioSchema>,
  ): Promise<StudioDto> {
    return this.studios.create(session.user, body);
  }

  @StudioAccess('member', 'weddings', 'read')
  @Get(':studioId')
  get(
    @ZodParams(studioParamsSchema) _params: z.output<typeof studioParamsSchema>,
    @CurrentStudio() studio: StudioContext,
  ): Promise<StudioDto> {
    return this.studios.get(studio);
  }
}
