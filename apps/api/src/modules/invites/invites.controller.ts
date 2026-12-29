import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import {
  householdLinkParamsSchema,
  markSentSchema,
  type InviteLinkDto,
  type IssueAllResultDto,
  type SendListDto,
} from '@wp/core/contracts/invites';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { BulkWrite } from '../../common/bulk-write.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { InvitesService } from './invites.service.js';

type Params = z.output<typeof householdLinkParamsSchema>;

@Controller('weddings/:weddingId')
export class InvitesController {
  constructor(private readonly invites: InvitesService) {}

  @WeddingAccess('invitation', 'read')
  @Get('invite-links')
  sendList(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<SendListDto> {
    return this.invites.sendList({ context, session });
  }

  @WeddingAccess('invitation', 'write')
  @BulkWrite()
  @Post('invite-links')
  @HttpCode(200)
  async issueAll(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<IssueAllResultDto> {
    return { issued: await this.invites.issueMissing({ context, session }) };
  }

  @WeddingAccess('invitation', 'read')
  @Get('households/:householdId/invite-link')
  status(
    @ZodParams(householdLinkParamsSchema) params: Params,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<InviteLinkDto> {
    return this.invites.status({ context, session }, params.householdId);
  }

  @WeddingAccess('invitation', 'write')
  @Post('households/:householdId/invite-link')
  @HttpCode(200)
  issue(
    @ZodParams(householdLinkParamsSchema) params: Params,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<InviteLinkDto> {
    return this.invites.issue({ context, session }, params.householdId);
  }

  @WeddingAccess('invitation', 'write')
  @Post('households/:householdId/invite-link/reissue')
  @HttpCode(200)
  reissue(
    @ZodParams(householdLinkParamsSchema) params: Params,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<InviteLinkDto> {
    return this.invites.reissue({ context, session }, params.householdId);
  }

  @WeddingAccess('invitation', 'write')
  @Delete('households/:householdId/invite-link')
  revoke(
    @ZodParams(householdLinkParamsSchema) params: Params,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<InviteLinkDto> {
    return this.invites.revoke({ context, session }, params.householdId);
  }

  @WeddingAccess('invitation', 'write')
  @Post('households/:householdId/deliveries')
  @HttpCode(200)
  markSent(
    @ZodParams(householdLinkParamsSchema) params: Params,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(markSentSchema) body: z.output<typeof markSentSchema>,
  ): Promise<InviteLinkDto> {
    return this.invites.markSent({ context, session }, params.householdId, body);
  }
}
