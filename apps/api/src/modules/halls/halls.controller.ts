import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { confirmQuerySchema } from '@wp/core/contracts/events';
import {
  applyHallSchema,
  createHallSchema,
  hallFromPlanSchema,
  hallParamsSchema,
  updateHallSchema,
  type ApplyHallDto,
  type HallDto,
  type HallSummaryDto,
} from '@wp/core/contracts/halls';
import { studioParamsSchema } from '@wp/core/contracts/studio';
import type { z } from 'zod';
import { CurrentSession, CurrentStudio, StudioAccess } from '../../access/decorators.js';
import type { SessionContext, StudioContext } from '../../access/types.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { HallsService } from './halls.service.js';

type HallParams = z.output<typeof hallParamsSchema>;

@Controller('studios/:studioId/halls')
export class HallsController {
  constructor(private readonly halls: HallsService) {}

  @StudioAccess('member', 'halls', 'read')
  @Get()
  list(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
  ): Promise<{ halls: HallSummaryDto[] }> {
    return this.halls.list(studio.studioId);
  }

  @StudioAccess('member', 'halls', 'write')
  @Post()
  create(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(createHallSchema) body: z.output<typeof createHallSchema>,
  ): Promise<HallDto> {
    return this.halls.create(studio, user, body);
  }

  @StudioAccess('member', 'halls', 'write')
  @Post('from-plan')
  fromPlan(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(hallFromPlanSchema) body: z.output<typeof hallFromPlanSchema>,
  ): Promise<HallDto> {
    return this.halls.createFromPlan(studio, user, body);
  }

  @StudioAccess('member', 'halls', 'read')
  @Get(':hallId')
  get(
    @ZodParams(hallParamsSchema) params: HallParams,
    @CurrentStudio() studio: StudioContext,
  ): Promise<HallDto> {
    return this.halls.get(studio.studioId, params.hallId);
  }

  @StudioAccess('member', 'halls', 'write')
  @Patch(':hallId')
  update(
    @ZodParams(hallParamsSchema) params: HallParams,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(updateHallSchema) body: z.output<typeof updateHallSchema>,
  ): Promise<HallDto> {
    return this.halls.update(studio, user, params.hallId, body);
  }

  @StudioAccess('member', 'halls', 'delete')
  @Delete(':hallId')
  @HttpCode(204)
  remove(
    @ZodParams(hallParamsSchema) params: HallParams,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<void> {
    return this.halls.remove(studio, user, params.hallId);
  }

  @StudioAccess('member', 'halls', 'write')
  @Post(':hallId/apply')
  @HttpCode(200)
  apply(
    @ZodParams(hallParamsSchema) params: HallParams,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodQuery(confirmQuerySchema) query: z.output<typeof confirmQuerySchema>,
    @ZodBody(applyHallSchema) body: z.output<typeof applyHallSchema>,
  ): Promise<ApplyHallDto> {
    return this.halls.apply(studio, user, params.hallId, body, query.confirm);
  }
}
