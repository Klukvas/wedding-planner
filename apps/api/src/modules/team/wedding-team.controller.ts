import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { confirmQuerySchema } from '@wp/core/contracts/events';
import {
  createWeddingInviteSchema,
  updateHelperSchema,
  weddingInviteParamsSchema,
  weddingMemberParamsSchema,
  type InviteDto,
  type UnlinkConsequencesDto,
  type WeddingTeamDto,
} from '@wp/core/contracts/team';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { StudioLinkService } from './studio-link.service.js';
import { WeddingTeamService } from './wedding-team.service.js';

type InviteParams = z.output<typeof weddingInviteParamsSchema>;
type MemberParams = z.output<typeof weddingMemberParamsSchema>;

@Controller('weddings/:weddingId')
export class WeddingTeamController {
  constructor(
    private readonly team: WeddingTeamService,
    private readonly link: StudioLinkService,
  ) {}

  @WeddingAccess('team', 'read')
  @Get('team')
  get(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<WeddingTeamDto> {
    return this.team.team(context, user);
  }

  @WeddingAccess('team', 'write')
  @Post('team/invites')
  invite(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(createWeddingInviteSchema) body: z.output<typeof createWeddingInviteSchema>,
  ): Promise<InviteDto> {
    return this.team.invite(context, user, body);
  }

  @WeddingAccess('team', 'write')
  @Post('team/invites/:inviteId/resend')
  @HttpCode(200)
  resend(
    @ZodParams(weddingInviteParamsSchema) params: InviteParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<InviteDto> {
    return this.team.resend(context, user, params.inviteId);
  }

  @WeddingAccess('team', 'delete')
  @Delete('team/invites/:inviteId')
  @HttpCode(204)
  revoke(
    @ZodParams(weddingInviteParamsSchema) params: InviteParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<void> {
    return this.team.revoke(context, user, params.inviteId);
  }

  @WeddingAccess('team', 'write')
  @Patch('team/members/:memberId')
  update(
    @ZodParams(weddingMemberParamsSchema) params: MemberParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(updateHelperSchema) body: z.output<typeof updateHelperSchema>,
  ): Promise<WeddingTeamDto> {
    return this.team.updateHelper(context, user, params.memberId, body.sections);
  }

  @WeddingAccess('team', 'delete')
  @Delete('team/members/:memberId')
  @HttpCode(204)
  remove(
    @ZodParams(weddingMemberParamsSchema) params: MemberParams,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<void> {
    return this.team.remove(context, user, params.memberId);
  }

  /** Giving up one's own access needs no more than having it. */
  @WeddingAccess('overview', 'read')
  @Delete('team/me')
  @HttpCode(204)
  leave(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<void> {
    return this.team.leave(context, user);
  }

  /**
   * Open to a lapsed or archived wedding on purpose: it only takes access away. Who may do it
   * is canUnlinkStudio, checked by the service.
   */
  @WeddingAccess('overview', 'read')
  @Delete('studio')
  unlink(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() { user }: SessionContext,
    @ZodQuery(confirmQuerySchema) query: z.output<typeof confirmQuerySchema>,
  ): Promise<UnlinkConsequencesDto> {
    return this.link.unlink(context, user, query.confirm);
  }
}
