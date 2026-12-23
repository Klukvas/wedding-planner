import { Module } from '@nestjs/common';
import { FloorModule } from '../floor/floor.module.js';
import { SeatingController } from './seating.controller.js';
import { SeatingService } from './seating.service.js';

@Module({
  imports: [FloorModule],
  controllers: [SeatingController],
  providers: [SeatingService],
})
export class SeatingModule {}
