import { Controller, Get, Post } from '@nestjs/common';
import { studioParamsSchema } from '@wp/core/contracts/studio';
import {
  createWeddingSchema,
  weddingParamsSchema,
  type WeddingDto,
  type WeddingSummaryDto,
} from '@wp/core/contracts/wedding';
import type { z } from 'zod';
import {
  Authenticated,
  CurrentSession,
  CurrentStudio,
  CurrentWedding,
  StudioAccess,
  WeddingAccess,
} from '../../access/decorators.js';
import type { SessionContext, StudioContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { WeddingsService } from './weddings.service.js';

@Controller('weddings')
export class WeddingsController {
  constructor(private readonly weddings: WeddingsService) {}

  @Authenticated()
  @Post()
  create(
    @CurrentSession() session: SessionContext,
    @ZodBody(createWeddingSchema) body: z.output<typeof createWeddingSchema>,
  ): Promise<WeddingSummaryDto> {
    return this.weddings.createForCouple(session.user, body);
  }

  @Authenticated()
  @Get()
  async list(
    @CurrentSession() session: SessionContext,
  ): Promise<{ weddings: WeddingSummaryDto[] }> {
    return { weddings: await this.weddings.list(session.user.id) };
  }

  @WeddingAccess('overview', 'read')
  @Get(':weddingId')
  get(
    @ZodParams(weddingParamsSchema) _params: z.output<typeof weddingParamsSchema>,
    @CurrentWedding() context: WeddingContext,
  ): Promise<WeddingDto> {
    return this.weddings.get(context);
  }
}

@Controller('studios/:studioId/weddings')
export class StudioWeddingsController {
  constructor(private readonly weddings: WeddingsService) {}

  @StudioAccess('member', 'weddings', 'write')
  @Post()
  create(
    @ZodParams(studioParamsSchema) _params: z.output<typeof studioParamsSchema>,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createWeddingSchema) body: z.output<typeof createWeddingSchema>,
  ): Promise<WeddingSummaryDto> {
    return this.weddings.createForStudio(studio, session.user, body);
  }
}
