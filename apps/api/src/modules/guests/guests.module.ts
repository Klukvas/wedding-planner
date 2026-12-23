import { Module } from '@nestjs/common';
import { DietaryService } from './dietary.service.js';
import { GuestsController } from './guests.controller.js';
import { GuestsService } from './guests.service.js';
import { ImportController } from './import.controller.js';
import { ImportService } from './import.service.js';

@Module({
  controllers: [GuestsController, ImportController],
  providers: [DietaryService, GuestsService, ImportService],
  exports: [GuestsService],
})
export class GuestsModule {}
