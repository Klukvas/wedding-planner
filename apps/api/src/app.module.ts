import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AccessGuard } from './access/access.guard.js';
import type { Logger } from './common/logger.js';
import { WriteAdmission } from './common/write-admission.js';
import type { AppConfig } from './config/env.js';
import { FEATURE_MODULES } from './modules/index.js';
import { PlatformModule } from './platform.module.js';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, logger: Logger): DynamicModule {
    return {
      module: AppModule,
      imports: [PlatformModule.forRoot(config, logger, 'api'), ...FEATURE_MODULES],
      providers: [
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_INTERCEPTOR, useClass: WriteAdmission },
      ],
    };
  }
}
