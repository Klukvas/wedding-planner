import { Controller, Delete, Get, HttpCode, Patch, Post, Put } from '@nestjs/common';
import {
  bulkGuestsSchema,
  createGuestSchema,
  createHouseholdSchema,
  dietaryInputSchema,
  guestListQuerySchema,
  guestParamsSchema,
  guestRemovalQuerySchema,
  householdParamsSchema,
  mergeHouseholdsSchema,
  mergePreviewSchema,
  splitHouseholdSchema,
  updateGuestSchema,
  updateHouseholdSchema,
  type AddedGuestDto,
  type BulkResultDto,
  type DietaryListDto,
  type GuestListDto,
  type HouseholdDto,
  type MergePreviewDto,
  type SplitResultDto,
} from '@wp/core/contracts/guests';
import { householdHistoryQuerySchema, type HouseholdHistoryDto } from '@wp/core/contracts/history';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { BulkWrite, ORDINARY } from '../../common/bulk-write.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { DietaryService } from './dietary.service.js';
import { GuestsService } from './guests.service.js';
import { HistoryService } from './history.service.js';
import { HouseholdsService } from './households.service.js';

type HouseholdParams = z.output<typeof householdParamsSchema>;
type GuestParams = z.output<typeof guestParamsSchema>;
type Confirm = z.output<typeof guestRemovalQuerySchema>;

@Controller('weddings/:weddingId')
export class GuestsController {
  constructor(
    private readonly guests: GuestsService,
    private readonly dietary: DietaryService,
    private readonly households: HouseholdsService,
    private readonly history: HistoryService,
  ) {}

  @WeddingAccess('guests', 'write')
  @Post('households/:householdId/split')
  @HttpCode(200)
  split(
    @ZodParams(householdParamsSchema) params: HouseholdParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(splitHouseholdSchema) body: z.output<typeof splitHouseholdSchema>,
  ): Promise<SplitResultDto> {
    return this.households.split({ context, session }, params.householdId, body);
  }

  @WeddingAccess('guests', 'delete')
  @Post('households/:householdId/merge/preview')
  @HttpCode(200)
  previewMerge(
    @ZodParams(householdParamsSchema) params: HouseholdParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(mergePreviewSchema) body: z.output<typeof mergePreviewSchema>,
  ): Promise<MergePreviewDto> {
    const caller = { context, session };
    return this.households.previewMerge(caller, params.householdId, body.sourceId);
  }

  /** Removes a household for good, so it takes the same right as deleting one. */
  @WeddingAccess('guests', 'delete')
  @Post('households/:householdId/merge')
  @HttpCode(200)
  merge(
    @ZodParams(householdParamsSchema) params: HouseholdParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(mergeHouseholdsSchema) body: z.output<typeof mergeHouseholdsSchema>,
  ): Promise<HouseholdDto> {
    return this.households.merge({ context, session }, params.householdId, body);
  }

  @WeddingAccess('guests', 'read')
  @Get('guests')
  list(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodQuery(guestListQuerySchema) query: z.output<typeof guestListQuerySchema>,
  ): Promise<GuestListDto> {
    return this.guests.list({ context, session }, query);
  }

  @WeddingAccess('guests', 'write')
  @BulkWrite({ list: ['guestIds', 'householdIds'], over: ORDINARY.rows })
  @Post('guests/bulk')
  @HttpCode(200)
  bulk(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(bulkGuestsSchema) body: z.output<typeof bulkGuestsSchema>,
  ): Promise<BulkResultDto> {
    return this.guests.bulk({ context, session }, body);
  }

  @WeddingAccess('guests', 'read')
  @Get('households/:householdId')
  household(
    @ZodParams(householdParamsSchema) params: HouseholdParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<HouseholdDto> {
    return this.guests.household({ context, session }, params.householdId);
  }

  @WeddingAccess('guests', 'read')
  @Get('households/:householdId/history')
  householdHistory(
    @ZodParams(householdParamsSchema) params: HouseholdParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodQuery(householdHistoryQuerySchema) query: z.output<typeof householdHistoryQuerySchema>,
  ): Promise<HouseholdHistoryDto> {
    return this.history.page({ context, session }, params.householdId, query);
  }

  @WeddingAccess('guests', 'write')
  @Post('households')
  create(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createHouseholdSchema) body: z.output<typeof createHouseholdSchema>,
  ): Promise<HouseholdDto> {
    return this.guests.createHousehold({ context, session }, body);
  }

  @WeddingAccess('guests', 'write')
  @Patch('households/:householdId')
  update(
    @ZodParams(householdParamsSchema) params: HouseholdParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateHouseholdSchema) body: z.output<typeof updateHouseholdSchema>,
  ): Promise<HouseholdDto> {
    return this.guests.updateHousehold({ context, session }, params.householdId, body);
  }

  @WeddingAccess('guests', 'delete')
  @Delete('households/:householdId')
  @HttpCode(204)
  remove(
    @ZodParams(householdParamsSchema) params: HouseholdParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodQuery(guestRemovalQuerySchema) query: Confirm,
  ): Promise<void> {
    return this.guests.deleteHousehold({ context, session }, params.householdId, query);
  }

  @WeddingAccess('guests', 'write')
  @Post('households/:householdId/restore')
  @HttpCode(200)
  restore(
    @ZodParams(householdParamsSchema) params: HouseholdParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<HouseholdDto> {
    return this.guests.restoreHousehold({ context, session }, params.householdId);
  }

  @WeddingAccess('guests', 'write')
  @Post('households/:householdId/guests')
  addGuest(
    @ZodParams(householdParamsSchema) params: HouseholdParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createGuestSchema) body: z.output<typeof createGuestSchema>,
  ): Promise<AddedGuestDto> {
    return this.guests.addGuest({ context, session }, params.householdId, body);
  }

  @WeddingAccess('guests', 'write')
  @Patch('guests/:guestId')
  updateGuest(
    @ZodParams(guestParamsSchema) params: GuestParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(updateGuestSchema) body: z.output<typeof updateGuestSchema>,
  ): Promise<HouseholdDto> {
    return this.guests.updateGuest({ context, session }, params.guestId, body);
  }

  @WeddingAccess('guests', 'delete')
  @Delete('guests/:guestId')
  @HttpCode(204)
  removeGuest(
    @ZodParams(guestParamsSchema) params: GuestParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodQuery(guestRemovalQuerySchema) query: Confirm,
  ): Promise<void> {
    return this.guests.deleteGuest({ context, session }, params.guestId, query);
  }

  @WeddingAccess('guests', 'write')
  @Post('guests/:guestId/restore')
  @HttpCode(200)
  restoreGuest(
    @ZodParams(guestParamsSchema) params: GuestParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<HouseholdDto> {
    return this.guests.restoreGuest({ context, session }, params.guestId);
  }

  @WeddingAccess('dietary', 'read')
  @Get('dietary')
  dietaryList(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() { wedding }: WeddingContext,
  ): Promise<DietaryListDto> {
    return this.dietary.list(wedding.id);
  }

  @WeddingAccess('dietary', 'write')
  @Put('guests/:guestId/dietary')
  @HttpCode(204)
  saveDietary(
    @ZodParams(guestParamsSchema) params: GuestParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(dietaryInputSchema) body: z.output<typeof dietaryInputSchema>,
  ): Promise<void> {
    return this.dietary.save({ context, session }, params.guestId, body);
  }

  @WeddingAccess('dietary', 'write')
  @Delete('guests/:guestId/dietary')
  @HttpCode(204)
  withdrawDietary(
    @ZodParams(guestParamsSchema) params: GuestParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.dietary.withdraw({ context, session }, params.guestId);
  }
}
