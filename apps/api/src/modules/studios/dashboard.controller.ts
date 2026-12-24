import { Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import {
  archiveWeddingsSchema,
  dashboardQuerySchema,
  exportQuerySchema,
  studioParamsSchema,
  type ArchiveWeddingsDto,
  type StudioDashboardDto,
} from '@wp/core/contracts/studio';
import type { z } from 'zod';
import { CurrentSession, CurrentStudio, StudioAccess } from '../../access/decorators.js';
import type { SessionContext, StudioContext } from '../../access/types.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { DashboardService } from './dashboard.service.js';

@Controller('studios/:studioId/weddings')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @StudioAccess('member', 'weddings', 'read')
  @Get()
  list(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @ZodQuery(dashboardQuerySchema) query: z.output<typeof dashboardQuerySchema>,
  ): Promise<StudioDashboardDto> {
    return this.dashboard.dashboard(studio, query);
  }

  @StudioAccess('member', 'weddings', 'write')
  @Post('archive')
  @HttpCode(200)
  setArchived(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(archiveWeddingsSchema) body: z.output<typeof archiveWeddingsSchema>,
  ): Promise<ArchiveWeddingsDto> {
    return this.dashboard.setArchived(studio, user, body);
  }

  @StudioAccess('member', 'weddings', 'read')
  @Get('export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="weddings.csv"')
  export(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodQuery(exportQuerySchema) query: z.output<typeof exportQuerySchema>,
  ): Promise<string> {
    return this.dashboard.export(studio, user, query, user.locale);
  }
}
