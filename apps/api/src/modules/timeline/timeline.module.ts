import { Module } from '@nestjs/common';
import { ContactsController } from './contacts.controller.js';
import { ContactsService } from './contacts.service.js';
import { PublicTimelineController } from './public-timeline.controller.js';
import { SharesService } from './shares.service.js';
import { TimelineController } from './timeline.controller.js';
import { TimelineService } from './timeline.service.js';

@Module({
  controllers: [TimelineController, ContactsController, PublicTimelineController],
  providers: [TimelineService, ContactsService, SharesService],
})
export class TimelineModule {}
