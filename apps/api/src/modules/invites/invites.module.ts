import { Module } from '@nestjs/common';
import { GuestSessionController } from './guest-session.controller.js';
import { InvitesController } from './invites.controller.js';
import { InvitesService } from './invites.service.js';

@Module({
  controllers: [InvitesController, GuestSessionController],
  providers: [InvitesService],
  exports: [InvitesService],
})
export class InvitesModule {}
