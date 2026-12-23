import { Module } from '@nestjs/common';
import { InvitesModule } from '../invites/invites.module.js';
import { InviteTokens } from './invite-tokens.js';
import { TeamInvitesController } from './invites.controller.js';
import { InvitesAcceptService } from './invites.service.js';
import { StudioLinkService } from './studio-link.service.js';
import { StudioTeamController } from './studio-team.controller.js';
import { StudioTeamService } from './studio-team.service.js';
import { WeddingTeamController } from './wedding-team.controller.js';
import { WeddingTeamService } from './wedding-team.service.js';

@Module({
  // The couple may replace their guest links while unlinking a studio.
  imports: [InvitesModule],
  controllers: [WeddingTeamController, StudioTeamController, TeamInvitesController],
  providers: [
    InviteTokens,
    InvitesAcceptService,
    StudioLinkService,
    StudioTeamService,
    WeddingTeamService,
  ],
})
export class TeamModule {}
