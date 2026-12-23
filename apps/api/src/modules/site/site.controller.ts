import {
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { LIMITS } from '@wp/config/limits';
import {
  focusSchema,
  siteFileParamsSchema,
  siteMediaParamsSchema,
  sitePublishSchema,
  siteUpdateSchema,
  siteUploadSchema,
  type SiteEditorDto,
} from '@wp/core/contracts/site';
import { AppError } from '@wp/core/errors';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  CurrentGuest,
  CurrentSession,
  CurrentWedding,
  GuestAccess,
  WeddingAccess,
} from '../../access/decorators.js';
import type { GuestContext, SessionContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { SiteService } from './site.service.js';

const upload = FileInterceptor('file', {
  limits: { fileSize: LIMITS.uploadMaxBytes, files: 1, fields: 3 },
});

/** A picture never changes under its id, but it stays private to the browser that may see it. */
function send(response: Response, picture: { data: Buffer; type: string }): void {
  response.setHeader('Content-Type', picture.type);
  response.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  response.end(picture.data);
}

@Controller('weddings/:weddingId/site')
export class SiteController {
  constructor(
    private readonly site: SiteService,
    private readonly limiter: RateLimiter,
  ) {}

  @WeddingAccess('invitation', 'read')
  @Get()
  get(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<SiteEditorDto> {
    return this.site.editor({ context, session });
  }

  @WeddingAccess('invitation', 'write')
  @Patch()
  update(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(siteUpdateSchema) body: z.output<typeof siteUpdateSchema>,
  ): Promise<SiteEditorDto> {
    return this.site.update({ context, session }, body);
  }

  @WeddingAccess('invitation', 'write')
  @Put('publication')
  publish(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(sitePublishSchema) body: z.output<typeof sitePublishSchema>,
  ): Promise<SiteEditorDto> {
    return this.site.publish({ context, session }, body.published);
  }

  @WeddingAccess('invitation', 'write')
  @Post('media')
  @HttpCode(200)
  @UseInterceptors(upload)
  async upload(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
    @ZodBody(siteUploadSchema) body: z.output<typeof siteUploadSchema>,
  ): Promise<SiteEditorDto> {
    await this.limiter.attempt([
      { key: `site-upload:${session.user.id}`, windowSeconds: 3600, maxAttempts: 120 },
    ]);
    if (!file) throw new AppError('unsupported_file', 'No file');
    return this.site.upload({ context, session }, body.target, file);
  }

  @WeddingAccess('invitation', 'write')
  @Put('media/:fileId/focus')
  focus(
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodParams(siteFileParamsSchema) params: z.output<typeof siteFileParamsSchema>,
    @ZodBody(focusSchema) body: z.output<typeof focusSchema>,
  ): Promise<SiteEditorDto> {
    return this.site.setFocus({ context, session }, params.fileId, body);
  }

  @WeddingAccess('invitation', 'read')
  @Get('media/:fileId/:name')
  async picture(
    @CurrentWedding() { wedding }: WeddingContext,
    @ZodParams(siteMediaParamsSchema) params: z.output<typeof siteMediaParamsSchema>,
    @Res() response: Response,
  ): Promise<void> {
    send(response, await this.site.cabinetPicture(wedding.id, params.fileId, params.name));
  }
}

@Controller('guest/:publicId/media')
export class GuestMediaController {
  constructor(private readonly site: SiteService) {}

  @GuestAccess()
  @Get(':fileId/:name')
  async picture(
    @CurrentGuest() guest: GuestContext,
    @ZodParams(siteMediaParamsSchema) params: z.output<typeof siteMediaParamsSchema>,
    @Res() response: Response,
  ): Promise<void> {
    send(response, await this.site.guestPicture(guest.weddingId, params.fileId, params.name));
  }
}
