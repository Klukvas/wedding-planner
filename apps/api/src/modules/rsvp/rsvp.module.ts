import { Module } from '@nestjs/common';
import { GuestsModule } from '../guests/guests.module.js';
import { InvitesModule } from '../invites/invites.module.js';
import { SiteModule } from '../site/site.module.js';
import { GuestController, PublicWeddingController } from './guest.controller.js';
import { ResponsesController } from './responses.controller.js';
import { RsvpService } from './rsvp.service.js';

@Module({
  imports: [GuestsModule, InvitesModule, SiteModule],
  controllers: [GuestController, PublicWeddingController, ResponsesController],
  providers: [RsvpService],
  exports: [RsvpService],
})
export class RsvpModule {}
