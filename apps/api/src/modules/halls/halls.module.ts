import { Module } from '@nestjs/common';
import { FloorModule } from '../floor/floor.module.js';
import { HallsController } from './halls.controller.js';
import { HallsService } from './halls.service.js';

@Module({
  imports: [FloorModule],
  controllers: [HallsController],
  providers: [HallsService],
})
export class HallsModule {}
