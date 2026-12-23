import { Module } from '@nestjs/common';
import { InvitesModule } from '../invites/invites.module.js';
import { DietaryService } from './dietary.service.js';
import { GuestsController } from './guests.controller.js';
import { GuestsService } from './guests.service.js';
import { HouseholdsService } from './households.service.js';
import { ImportController } from './import.controller.js';
import { ImportService } from './import.service.js';

@Module({
  imports: [InvitesModule],
  controllers: [GuestsController, ImportController],
  providers: [DietaryService, GuestsService, HouseholdsService, ImportService],
  exports: [GuestsService],
})
export class GuestsModule {}
