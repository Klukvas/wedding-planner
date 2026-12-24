import { Module } from '@nestjs/common';
import { FloorModule } from '../floor/floor.module.js';
import { PrintDataLoader } from './data.js';
import { ExportWorker } from './export.worker.js';
import { PrintController } from './print.controller.js';
import { PrintService } from './print.service.js';

@Module({
  imports: [FloorModule],
  controllers: [PrintController],
  providers: [ExportWorker, PrintDataLoader, PrintService],
  exports: [ExportWorker],
})
export class PrintModule {}
