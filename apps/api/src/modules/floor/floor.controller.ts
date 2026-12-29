import { Controller, Delete, Get, HttpCode, Patch, Post, Put } from '@nestjs/common';
import {
  bulkMoveSchema,
  changesQuerySchema,
  createElementSchema,
  createPlanSchema,
  duplicateElementSchema,
  elementParamsSchema,
  floorParamsSchema,
  patchElementSchema,
  patchPlanSchema,
  type BulkMoveResultDto,
  type ElementResultDto,
  type FloorChangesDto,
  type FloorPayloadDto,
  type PlanResultDto,
} from '@wp/core/contracts/floor';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { BulkWrite, ORDINARY } from '../../common/bulk-write.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { FloorService } from './floor.service.js';
import { IfMatch } from './if-match.js';

type FloorParams = z.output<typeof floorParamsSchema>;
type ElementParams = z.output<typeof elementParamsSchema>;

@Controller('weddings/:weddingId/events/:eventId/floor')
export class FloorController {
  constructor(private readonly floor: FloorService) {}

  @WeddingAccess('seating', 'read')
  @Get()
  get(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentWedding() context: WeddingContext,
  ): Promise<FloorPayloadDto> {
    return this.floor.payload(context, ref);
  }

  @WeddingAccess('seating', 'write')
  @Put()
  ensure(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentWedding() context: WeddingContext,
    @ZodBody(createPlanSchema) body: z.output<typeof createPlanSchema>,
  ): Promise<FloorPayloadDto> {
    return this.floor.ensure(context, ref, body);
  }

  @WeddingAccess('seating', 'write')
  @Patch()
  resize(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentSession() session: SessionContext,
    @IfMatch() ifMatch: number,
    @ZodBody(patchPlanSchema) body: z.output<typeof patchPlanSchema>,
  ): Promise<PlanResultDto> {
    return this.floor.resize(ref, session.user, ifMatch, body);
  }

  @WeddingAccess('seating', 'read')
  @Get('changes')
  changes(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentWedding() context: WeddingContext,
    @ZodQuery(changesQuerySchema) query: z.output<typeof changesQuerySchema>,
  ): Promise<FloorChangesDto> {
    return this.floor.changes(context, ref, query.since);
  }

  @WeddingAccess('seating', 'write')
  @Post('elements')
  create(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentSession() session: SessionContext,
    @ZodBody(createElementSchema) body: z.output<typeof createElementSchema>,
  ): Promise<ElementResultDto> {
    return this.floor.create(ref, session.user, body);
  }

  @WeddingAccess('seating', 'write')
  @HttpCode(200)
  @BulkWrite({ list: 'moves', over: ORDINARY.moves })
  @Post('elements/bulk')
  move(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentSession() session: SessionContext,
    @ZodBody(bulkMoveSchema) body: z.output<typeof bulkMoveSchema>,
  ): Promise<BulkMoveResultDto> {
    return this.floor.move(ref, session.user, body);
  }

  @WeddingAccess('seating', 'write')
  @Patch('elements/:elementId')
  update(
    @ZodParams(elementParamsSchema) { elementId, ...ref }: ElementParams,
    @CurrentSession() session: SessionContext,
    @IfMatch() ifMatch: number,
    @ZodBody(patchElementSchema) body: z.output<typeof patchElementSchema>,
  ): Promise<ElementResultDto> {
    return this.floor.update(ref, session.user, elementId, ifMatch, body);
  }

  // Removing from a layout is editing it, so helpers with the section may do it.
  @WeddingAccess('seating', 'write')
  @Delete('elements/:elementId')
  remove(
    @ZodParams(elementParamsSchema) { elementId, ...ref }: ElementParams,
    @CurrentSession() session: SessionContext,
    @IfMatch() ifMatch: number,
  ): Promise<ElementResultDto> {
    return this.floor.remove(ref, session.user, elementId, ifMatch);
  }

  @WeddingAccess('seating', 'write')
  @HttpCode(200)
  @Post('elements/:elementId/restore')
  restore(
    @ZodParams(elementParamsSchema) { elementId, ...ref }: ElementParams,
    @CurrentSession() session: SessionContext,
    @IfMatch() ifMatch: number,
  ): Promise<ElementResultDto> {
    return this.floor.restore(ref, session.user, elementId, ifMatch);
  }

  @WeddingAccess('seating', 'write')
  @Post('elements/:elementId/duplicate')
  duplicate(
    @ZodParams(elementParamsSchema) { elementId, ...ref }: ElementParams,
    @CurrentSession() session: SessionContext,
    @ZodBody(duplicateElementSchema) body: z.output<typeof duplicateElementSchema>,
  ): Promise<ElementResultDto> {
    return this.floor.duplicate(ref, session.user, elementId, body.id);
  }
}
