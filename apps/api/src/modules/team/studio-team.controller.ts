import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import { studioParamsSchema } from '@wp/core/contracts/studio';
import {
  createStudioInviteSchema,
  removeStudioMemberQuerySchema,
  studioInviteParamsSchema,
  studioMemberParamsSchema,
  transferOwnershipSchema,
  type InvitedHelperDto,
  type InviteDto,
  type RemovedStudioMemberDto,
  type StudioTeamDto,
} from '@wp/core/contracts/team';
import type { z } from 'zod';
import { CurrentSession, CurrentStudio, StudioAccess } from '../../access/decorators.js';
import type { SessionContext, StudioContext } from '../../access/types.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { StudioTeamService } from './studio-team.service.js';

type InviteParams = z.output<typeof studioInviteParamsSchema>;
type MemberParams = z.output<typeof studioMemberParamsSchema>;

@Controller('studios/:studioId/team')
export class StudioTeamController {
  constructor(private readonly team: StudioTeamService) {}

  @StudioAccess('member', 'team', 'read')
  @Get()
  get(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<StudioTeamDto> {
    return this.team.team(studio, user);
  }

  @StudioAccess('owner', 'team', 'write')
  @Post('invites')
  invite(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(createStudioInviteSchema) body: z.output<typeof createStudioInviteSchema>,
  ): Promise<InviteDto> {
    return this.team.invite(studio, user, body.email);
  }

  @StudioAccess('owner', 'team', 'write')
  @Post('invites/:inviteId/resend')
  @HttpCode(200)
  resend(
    @ZodParams(studioInviteParamsSchema) params: InviteParams,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<InviteDto> {
    return this.team.resend(studio, user, params.inviteId);
  }

  @StudioAccess('owner', 'team', 'delete')
  @Delete('invites/:inviteId')
  @HttpCode(204)
  revoke(
    @ZodParams(studioInviteParamsSchema) params: InviteParams,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<void> {
    return this.team.revoke(studio, user, params.inviteId);
  }

  @StudioAccess('owner', 'team', 'read')
  @Get('members/:memberId/helpers')
  invitedHelpers(
    @ZodParams(studioMemberParamsSchema) params: MemberParams,
    @CurrentStudio() studio: StudioContext,
  ): Promise<{ helpers: InvitedHelperDto[] }> {
    return this.team.invitedHelpers(studio, params.memberId);
  }

  @StudioAccess('owner', 'team', 'delete')
  @Delete('members/:memberId')
  remove(
    @ZodParams(studioMemberParamsSchema) params: MemberParams,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodQuery(removeStudioMemberQuerySchema)
    query: z.output<typeof removeStudioMemberQuerySchema>,
  ): Promise<RemovedStudioMemberDto> {
    return this.team.remove(studio, user, params.memberId, query.revokeHelpers);
  }

  /** Any member may leave, whatever the state of the subscription. */
  @StudioAccess('member', 'weddings', 'read')
  @Delete('me')
  @HttpCode(204)
  leave(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<void> {
    return this.team.leave(studio, user);
  }

  @StudioAccess('owner', 'team', 'write')
  @Post('transfer')
  @HttpCode(204)
  transfer(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(transferOwnershipSchema) body: z.output<typeof transferOwnershipSchema>,
  ): Promise<void> {
    return this.team.transfer(studio, user, body.memberId);
  }
}
