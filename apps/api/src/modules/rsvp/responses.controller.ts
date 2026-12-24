import { Controller, Get, HttpCode, Inject, Post, Put } from '@nestjs/common';
import { householdParamsSchema, type HouseholdDto } from '@wp/core/contracts/guests';
import { feedQuerySchema, setResponsesSchema, type FeedDto } from '@wp/core/contracts/rsvp';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import { can } from '@wp/core/policy';
import type { Db } from '@wp/db';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { DB } from '../../infra/tokens.js';
import { GuestsService } from '../guests/guests.service.js';
import { feedPage } from './feed.js';
import { RsvpService } from './rsvp.service.js';

@Controller('weddings/:weddingId')
export class ResponsesController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rsvp: RsvpService,
    private readonly guests: GuestsService,
  ) {}

  @WeddingAccess('guests', 'write')
  @Put('households/:householdId/responses')
  async set(
    @ZodParams(householdParamsSchema) params: z.output<typeof householdParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(setResponsesSchema) body: z.output<typeof setResponsesSchema>,
  ): Promise<HouseholdDto> {
    const caller = { context, session };
    await this.rsvp.setResponses(caller, params.householdId, body);
    return this.guests.household(caller, params.householdId);
  }

  @WeddingAccess('guests', 'read')
  @Get('feed')
  feed(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() { wedding, facts }: WeddingContext,
    @CurrentSession() { user }: SessionContext,
    @ZodQuery(feedQuerySchema) query: z.output<typeof feedQuerySchema>,
  ): Promise<FeedDto> {
    return feedPage(this.db, wedding.id, user.id, query, can(facts, 'dietary', 'read'));
  }

  /** A personal "read up to here" marker, so it needs no more than reading. */
  @WeddingAccess('guests', 'read')
  @Post('feed/seen')
  @HttpCode(204)
  async seen(
    @CurrentWedding() { wedding }: WeddingContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<void> {
    await this.db.weddingMember.updateMany({
      where: { weddingId: wedding.id, userId: user.id },
      data: { feedSeenAt: new Date() },
    });
  }
}
