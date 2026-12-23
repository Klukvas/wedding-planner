import { Module } from '@nestjs/common';
import { SiteModule } from '../site/site.module.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';

@Module({
  imports: [SiteModule],
  controllers: [AiController],
  providers: [AiService],
})
export class AiModule {}
