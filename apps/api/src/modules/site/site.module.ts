import { Module } from '@nestjs/common';
import { SiteMedia } from './media.service.js';
import { GuestMediaController, SiteController } from './site.controller.js';
import { SiteService } from './site.service.js';

@Module({
  controllers: [SiteController, GuestMediaController],
  providers: [SiteMedia, SiteService],
  exports: [SiteMedia, SiteService],
})
export class SiteModule {}
