import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  createShareSchema,
  previewShareSchema,
  type SharePreviewDto,
  createTimelineItemSchema,
  reorderTimelineSchema,
  shareParamsSchema,
  shiftTimelineSchema,
  timelineItemParamsSchema,
  timelineParamsSchema,
  updateTimelineItemSchema,
  type TimelineDto,
  type TimelineShareDto,
} from '@wp/core/contracts/timeline';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, Feature, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { SharesService } from './shares.service.js';
import { TimelineService } from './timeline.service.js';

@Feature('timeline')
@Controller('weddings/:weddingId/timeline')
export class TimelineController {
  constructor(
    private readonly timeline: TimelineService,
    private readonly shares: SharesService,
  ) {}

  @WeddingAccess('timeline', 'read')
  @Get()
  get(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<TimelineDto> {
    return this.timeline.get({ context, session });
  }

  @WeddingAccess('timeline', 'write')
  @Post('items')
  create(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createTimelineItemSchema) body: z.output<typeof createTimelineItemSchema>,
  ): Promise<{ id: string }> {
    return this.timeline.create({ context, session }, body);
  }

  @WeddingAccess('timeline', 'write')
  @Patch('items/:itemId')
  @HttpCode(204)
  update(
    @ZodParams(timelineItemParamsSchema) params: z.output<typeof timelineItemParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateTimelineItemSchema) body: z.output<typeof updateTimelineItemSchema>,
  ): Promise<void> {
    return this.timeline.update({ context, session }, params.itemId, body);
  }

  @WeddingAccess('timeline', 'write')
  @Delete('items/:itemId')
  @HttpCode(204)
  remove(
    @ZodParams(timelineItemParamsSchema) params: z.output<typeof timelineItemParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.timeline.remove({ context, session }, params.itemId);
  }

  @WeddingAccess('timeline', 'write')
  @Post('shift')
  @HttpCode(204)
  shift(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(shiftTimelineSchema) body: z.output<typeof shiftTimelineSchema>,
  ): Promise<void> {
    return this.timeline.shift({ context, session }, body);
  }

  @WeddingAccess('timeline', 'write')
  @Post('reorder')
  @HttpCode(204)
  reorder(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(reorderTimelineSchema) body: z.output<typeof reorderTimelineSchema>,
  ): Promise<void> {
    return this.timeline.reorder({ context, session }, body);
  }

  @WeddingAccess('timeline', 'read')
  @Get('shares')
  listShares(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<TimelineShareDto[]> {
    return this.shares.list({ context, session });
  }

  @WeddingAccess('timeline', 'write')
  @Post('shares/preview')
  @HttpCode(200)
  previewShare(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(previewShareSchema) body: z.output<typeof previewShareSchema>,
  ): Promise<SharePreviewDto> {
    return this.shares.preview({ context, session }, body);
  }

  @WeddingAccess('timeline', 'write')
  @Post('shares')
  createShare(
    @ZodParams(timelineParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createShareSchema) body: z.output<typeof createShareSchema>,
  ): Promise<TimelineShareDto> {
    return this.shares.create({ context, session }, body);
  }

  @WeddingAccess('timeline', 'read')
  @Delete('shares/:shareId')
  @HttpCode(204)
  revoke(
    @ZodParams(shareParamsSchema) params: z.output<typeof shareParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.shares.revoke({ context, session }, params.shareId);
  }
}
