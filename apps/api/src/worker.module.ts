import { Module, type DynamicModule } from '@nestjs/common';
import type { ReportBudget } from '@wp/core/report-store';
import type { Logger } from './common/logger.js';
import type { AppConfig } from './config/env.js';
import { FEATURE_MODULES } from './modules/index.js';
import { PlatformModule } from './platform.module.js';

@Module({})
export class WorkerModule {
  /**
   * Command line tools call this without a budget and share 'cli', so a new tool can never use
   * up the worker's reports; only worker.ts passes 'worker'.
   */
  static forRoot(
    config: AppConfig,
    logger: Logger,
    budget: Extract<ReportBudget, 'worker' | 'cli'> = 'cli',
  ): DynamicModule {
    return {
      module: WorkerModule,
      imports: [PlatformModule.forRoot(config, logger, budget), ...FEATURE_MODULES],
    };
  }
}
