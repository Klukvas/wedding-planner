import { Controller, Get, Patch, Post } from '@nestjs/common';
import {
  duplicateWeddingSchema,
  studioParamsSchema,
  studioWeddingExtrasSchema,
  studioWeddingParamsSchema,
} from '@wp/core/contracts/studio';
import {
  createWeddingSchema,
  rescheduleWeddingSchema,
  updateWeddingSchema,
  weddingParamsSchema,
  type OverviewDto,
  type WeddingDto,
  type WeddingSettingsDto,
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
import { BulkWrite } from '../../common/bulk-write.js';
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

  @WeddingAccess('overview', 'read')
  @Get(':weddingId/overview')
  overview(
    @ZodParams(weddingParamsSchema) _params: z.output<typeof weddingParamsSchema>,
    @CurrentWedding() context: WeddingContext,
  ): Promise<OverviewDto> {
    return this.weddings.overview(context);
  }

  @WeddingAccess('settings', 'read')
  @Get(':weddingId/settings')
  settings(
    @ZodParams(weddingParamsSchema) _params: z.output<typeof weddingParamsSchema>,
    @CurrentWedding() context: WeddingContext,
  ): WeddingSettingsDto {
    return this.weddings.settings(context);
  }

  @WeddingAccess('settings', 'write')
  @Patch(':weddingId/settings')
  update(
    @ZodParams(weddingParamsSchema) _params: z.output<typeof weddingParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateWeddingSchema) body: z.output<typeof updateWeddingSchema>,
  ): Promise<WeddingSettingsDto> {
    return this.weddings.update(context, session, body);
  }

  @WeddingAccess('settings', 'reschedule')
  @Patch(':weddingId/date')
  reschedule(
    @ZodParams(weddingParamsSchema) _params: z.output<typeof weddingParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(rescheduleWeddingSchema) body: z.output<typeof rescheduleWeddingSchema>,
  ): Promise<WeddingSettingsDto> {
    return this.weddings.reschedule(context, session, body);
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
    @ZodBody(studioWeddingExtrasSchema) extras: z.output<typeof studioWeddingExtrasSchema>,
  ): Promise<WeddingSummaryDto> {
    return this.weddings.createForStudio(studio, session.user, body, extras);
  }

  @StudioAccess('member', 'weddings', 'write')
  @BulkWrite()
  @Post(':weddingId/duplicate')
  duplicate(
    @ZodParams(studioWeddingParamsSchema) params: z.output<typeof studioWeddingParamsSchema>,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(duplicateWeddingSchema) body: z.output<typeof duplicateWeddingSchema>,
  ): Promise<WeddingSummaryDto> {
    return this.weddings.duplicateForStudio(studio, session.user, params.weddingId, body);
  }
}
