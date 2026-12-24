import { Controller, Delete, Get, HttpCode, Post, StreamableFile } from '@nestjs/common';
import {
  createExportSchema,
  exportDownloadQuerySchema,
  exportParamsSchema,
  type ExportDto,
  type ExportListDto,
} from '@wp/core/contracts/print';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { PrintService } from './print.service.js';

/** Making a document only reads the wedding, so it stays possible once it is read-only. */
@Controller('weddings/:weddingId/exports')
export class PrintController {
  constructor(
    private readonly print: PrintService,
    private readonly limiter: RateLimiter,
  ) {}

  @WeddingAccess('print', 'read')
  @Get()
  list(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<ExportListDto> {
    return this.print.list({ context, session });
  }

  @WeddingAccess('print', 'read')
  @Post()
  @HttpCode(202)
  async create(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(createExportSchema) body: z.output<typeof createExportSchema>,
  ): Promise<ExportDto> {
    await this.limiter.attempt([
      { key: `print:${session.user.id}`, windowSeconds: 3600, maxAttempts: 60 },
    ]);
    return this.print.create({ context, session }, body);
  }

  @WeddingAccess('print', 'read')
  @Get(':exportId')
  get(
    @ZodParams(exportParamsSchema) params: z.output<typeof exportParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<ExportDto> {
    return this.print.get({ context, session }, params.exportId);
  }

  @WeddingAccess('print', 'read')
  @Get(':exportId/download')
  async download(
    @ZodParams(exportParamsSchema) params: z.output<typeof exportParamsSchema>,
    @ZodQuery(exportDownloadQuerySchema) query: z.output<typeof exportDownloadQuerySchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<StreamableFile> {
    const file = await this.print.download({ context, session }, params.exportId, query);
    return new StreamableFile(file.data, {
      type: file.type,
      disposition: `attachment; filename="${file.name}"`,
      length: file.data.length,
    });
  }

  @WeddingAccess('print', 'write')
  @Delete(':exportId')
  @HttpCode(204)
  remove(
    @ZodParams(exportParamsSchema) params: z.output<typeof exportParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<void> {
    return this.print.remove({ context, session }, params.exportId);
  }
}
