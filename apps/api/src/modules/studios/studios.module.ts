import { Module } from '@nestjs/common';
import { BrandController, PublicBrandController } from './brand.controller.js';
import { BrandService } from './brand.service.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';
import { StudiosController } from './studios.controller.js';
import { StudiosService } from './studios.service.js';

@Module({
  controllers: [StudiosController, DashboardController, BrandController, PublicBrandController],
  providers: [StudiosService, DashboardService, BrandService],
  exports: [StudiosService],
})
export class StudiosModule {}
