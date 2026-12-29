import { Module } from '@nestjs/common';
import { InvitesModule } from '../invites/invites.module.js';
import { DietExports } from '../privacy/diet-exports.js';
import { DietaryService } from './dietary.service.js';
import { ExportController } from './export.controller.js';
import { ExportService } from './export.service.js';
import { GuestsController } from './guests.controller.js';
import { GuestsService } from './guests.service.js';
import { HistoryService } from './history.service.js';
import { HouseholdsService } from './households.service.js';
import { ImportController } from './import.controller.js';
import { ImportStore } from './import-store.js';
import { ImportService } from './import.service.js';

@Module({
  imports: [InvitesModule],
  controllers: [GuestsController, ImportController, ExportController],
  providers: [
    DietaryService,
    DietExports,
    ExportService,
    GuestsService,
    HistoryService,
    HouseholdsService,
    ImportService,
    ImportStore,
  ],
  exports: [DietExports, GuestsService],
})
export class GuestsModule {}
