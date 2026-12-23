import { Module } from '@nestjs/common';
import { StudioWeddingsController, WeddingsController } from './weddings.controller.js';
import { WeddingsService } from './weddings.service.js';

@Module({
  controllers: [WeddingsController, StudioWeddingsController],
  providers: [WeddingsService],
  exports: [WeddingsService],
})
export class WeddingsModule {}
