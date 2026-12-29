import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { floorParamsSchema, type RevisionDto } from '@wp/core/contracts/floor';
import {
  autoseatSchema,
  ruleParamsSchema,
  ruleSchema,
  seatAtTableSchema,
  seatingBatchSchema,
  type AutoseatProposalDto,
  type ReleaseResultDto,
  type RuleResultDto,
  type SeatingResultDto,
  type ViolationsDto,
} from '@wp/core/contracts/seating';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { BulkWrite, ORDINARY } from '../../common/bulk-write.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { IfMatch } from '../floor/if-match.js';
import { SeatingService } from './seating.service.js';

type FloorParams = z.output<typeof floorParamsSchema>;
type RuleParams = z.output<typeof ruleParamsSchema>;

@Controller('weddings/:weddingId/events/:eventId/seating')
export class SeatingController {
  constructor(private readonly seating: SeatingService) {}

  @WeddingAccess('seating', 'write')
  @HttpCode(200)
  @BulkWrite({ list: 'ops', over: ORDINARY.seats })
  @Post('batch')
  batch(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentSession() session: SessionContext,
    @ZodBody(seatingBatchSchema) body: z.output<typeof seatingBatchSchema>,
  ): Promise<SeatingResultDto> {
    return this.seating.batch(ref, session.user, body);
  }

  @WeddingAccess('seating', 'write')
  @HttpCode(200)
  @Post('at-table')
  atTable(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentSession() session: SessionContext,
    @ZodBody(seatAtTableSchema) body: z.output<typeof seatAtTableSchema>,
  ): Promise<SeatingResultDto> {
    return this.seating.seatAtTable(ref, session.user, body);
  }

  @WeddingAccess('seating', 'write')
  @HttpCode(200)
  @BulkWrite()
  @Post('release-declined')
  releaseDeclined(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentSession() session: SessionContext,
  ): Promise<ReleaseResultDto> {
    return this.seating.releaseDeclined(ref, session.user);
  }

  @WeddingAccess('seating', 'read')
  @Get('violations')
  violations(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentWedding() context: WeddingContext,
  ): Promise<ViolationsDto> {
    return this.seating.violations(context, ref);
  }

  @WeddingAccess('seating', 'write')
  @HttpCode(200)
  @BulkWrite()
  @Post('autoseat')
  autoseat(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @ZodBody(autoseatSchema) body: z.output<typeof autoseatSchema>,
  ): Promise<AutoseatProposalDto> {
    return this.seating.propose(ref, body.reseat);
  }

  @WeddingAccess('seating', 'write')
  @Post('rules')
  createRule(
    @ZodParams(floorParamsSchema) ref: FloorParams,
    @CurrentSession() session: SessionContext,
    @ZodBody(ruleSchema) body: z.output<typeof ruleSchema>,
  ): Promise<RuleResultDto> {
    return this.seating.saveRule(ref, session.user, body);
  }

  @WeddingAccess('seating', 'write')
  @Patch('rules/:ruleId')
  updateRule(
    @ZodParams(ruleParamsSchema) { ruleId, ...ref }: RuleParams,
    @CurrentSession() session: SessionContext,
    @IfMatch() ifMatch: number,
    @ZodBody(ruleSchema) body: z.output<typeof ruleSchema>,
  ): Promise<RuleResultDto> {
    return this.seating.saveRule(ref, session.user, body, { id: ruleId, revision: ifMatch });
  }

  @WeddingAccess('seating', 'write')
  @Delete('rules/:ruleId')
  removeRule(
    @ZodParams(ruleParamsSchema) { ruleId, ...ref }: RuleParams,
    @CurrentSession() session: SessionContext,
    @IfMatch() ifMatch: number,
  ): Promise<RevisionDto> {
    return this.seating.removeRule(ref, session.user, { id: ruleId, revision: ifMatch });
  }
}
