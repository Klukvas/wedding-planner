import { Module } from '@nestjs/common';
import { FinderController, FinderSettingsController } from './finder.controller.js';
import { FinderService } from './finder.service.js';

@Module({
  controllers: [FinderController, FinderSettingsController],
  providers: [FinderService],
})
export class FinderModule {}
