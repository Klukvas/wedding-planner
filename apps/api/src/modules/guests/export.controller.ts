import { Controller, Get, StreamableFile } from '@nestjs/common';
import { guestExportQuerySchema } from '@wp/core/contracts/guests';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodParams, ZodQuery } from '../../common/zod.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { ExportService } from './export.service.js';

@Controller('weddings/:weddingId/guests/export')
export class ExportController {
  constructor(
    private readonly exports: ExportService,
    private readonly limiter: RateLimiter,
  ) {}

  /** The guest list with every answer, as a download. */
  @WeddingAccess('guests', 'read')
  @Get()
  async download(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodQuery(guestExportQuerySchema) query: z.output<typeof guestExportQuerySchema>,
  ): Promise<StreamableFile> {
    await this.limiter.attempt([
      { key: `export:${session.user.id}`, windowSeconds: 3600, maxAttempts: 60 },
    ]);
    const file = await this.exports.guests({ context, session }, query);
    return new StreamableFile(file.stream, {
      type: file.type,
      disposition: `attachment; filename="${file.name}"`,
    });
  }
}
