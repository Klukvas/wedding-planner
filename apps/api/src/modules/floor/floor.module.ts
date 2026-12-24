import { Module } from '@nestjs/common';
import { FloorController } from './floor.controller.js';
import { FloorService } from './floor.service.js';
import { PlanStore } from './plan-store.js';
import { VersionsController } from './versions.controller.js';
import { VersionsService } from './versions.service.js';

@Module({
  controllers: [FloorController, VersionsController],
  providers: [FloorService, PlanStore, VersionsService],
  // VersionsService.snapshotForExport is for the print module.
  exports: [PlanStore, VersionsService],
})
export class FloorModule {}
