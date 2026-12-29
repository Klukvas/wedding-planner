import { Module } from '@nestjs/common';
import { BrowserReportsController } from './browser-reports.controller.js';

@Module({ controllers: [BrowserReportsController] })
export class MonitoringModule {}
