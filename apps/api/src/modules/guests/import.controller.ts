import { Controller, HttpCode, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import {
  importCommitSchema,
  importPreviewSchema,
  type ImportPreviewDto,
  type ImportResultDto,
} from '@wp/core/contracts/guests';
import type { z } from 'zod';
import { CurrentSession, CurrentWedding, WeddingAccess } from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { boundedUpload } from '../../common/bounded-upload.js';
import { BulkWrite } from '../../common/bulk-write.js';
import { ZodBody } from '../../common/zod.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { ImportService } from './import.service.js';

const upload = boundedUpload('file', {
  limits: { fileSize: LIMITS.uploadMaxBytes, files: 1, fields: 5 },
});

@Controller('weddings/:weddingId/guests/import')
export class ImportController {
  constructor(
    private readonly imports: ImportService,
    private readonly limiter: RateLimiter,
  ) {}

  /** JSON with pasted text or a new mapping, or multipart with the file in "file". */
  @WeddingAccess('guests', 'write')
  @BulkWrite()
  @Post('preview')
  @HttpCode(200)
  @UseInterceptors(upload)
  async preview(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @ZodBody(importPreviewSchema.default({})) body: z.output<typeof importPreviewSchema>,
  ): Promise<ImportPreviewDto> {
    await this.limiter.attempt([
      { key: `import:${session.user.id}`, windowSeconds: 3600, maxAttempts: 200 },
    ]);
    return this.imports.preview({ context, session }, file?.buffer, body);
  }

  @WeddingAccess('guests', 'write')
  @BulkWrite()
  @Post('commit')
  @HttpCode(200)
  commit(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(importCommitSchema) body: z.output<typeof importCommitSchema>,
  ): Promise<ImportResultDto> {
    return this.imports.commit({ context, session }, body);
  }
}
