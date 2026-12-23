import { Module } from '@nestjs/common';
import { PublicTimelineController } from './public-timeline.controller.js';
import { SharesService } from './shares.service.js';
import { TimelineController } from './timeline.controller.js';
import { TimelineService } from './timeline.service.js';

@Module({
  controllers: [TimelineController, PublicTimelineController],
  providers: [TimelineService, SharesService],
})
export class TimelineModule {}
