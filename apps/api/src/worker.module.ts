import { Module, type DynamicModule } from '@nestjs/common';
import type { Logger } from './common/logger.js';
import type { AppConfig } from './config/env.js';
import { FEATURE_MODULES } from './modules/index.js';
import { PlatformModule } from './platform.module.js';

@Module({})
export class WorkerModule {
  static forRoot(config: AppConfig, logger: Logger): DynamicModule {
    return {
      module: WorkerModule,
      imports: [PlatformModule.forRoot(config, logger), ...FEATURE_MODULES],
    };
  }
}
