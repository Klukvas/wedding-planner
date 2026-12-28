import {
  Controller,
  Delete,
  Get,
  Inject,
  Patch,
  Put,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  LOGO_MAX_BYTES,
  logoParamsSchema,
  studioParamsSchema,
  subdomainParamsSchema,
  type SubdomainAvailabilityDto,
  updateBrandSchema,
  type BrandDto,
  type StudioBrandDto,
} from '@wp/core/contracts/studio';
import { AppError } from '@wp/core/errors';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import {
  CurrentSession,
  CurrentStudio,
  Feature,
  Public,
  StudioAccess,
} from '../../access/decorators.js';
import type { SessionContext, StudioContext } from '../../access/types.js';
import { clientIp } from '../../common/client-ip.js';
import { boundedUpload } from '../../common/bounded-upload.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG } from '../../infra/tokens.js';
import { BrandService } from './brand.service.js';

const upload = boundedUpload('file', {
  limits: { fileSize: LOGO_MAX_BYTES, files: 1, fields: 0 },
});

@Feature('studioBranding')
@Controller('studios/:studioId/brand')
export class BrandController {
  constructor(
    private readonly brand: BrandService,
    private readonly limiter: RateLimiter,
  ) {}

  @StudioAccess('member', 'brand', 'read')
  @Get()
  get(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
  ): Promise<StudioBrandDto> {
    return this.brand.get(studio.studioId);
  }

  /** The same name in the query as in the public route. */
  @StudioAccess('member', 'brand', 'read')
  @Get('availability')
  async availability(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodQuery(subdomainParamsSchema) query: z.output<typeof subdomainParamsSchema>,
  ): Promise<SubdomainAvailabilityDto> {
    await this.limiter.attempt([
      { key: `subdomain:${user.id}`, windowSeconds: 900, maxAttempts: 300 },
    ]);
    return this.brand.availability(studio.studioId, query.subdomain);
  }

  @StudioAccess('owner', 'brand', 'write')
  @Patch()
  update(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(updateBrandSchema) body: z.output<typeof updateBrandSchema>,
  ): Promise<StudioBrandDto> {
    return this.brand.update(studio.studioId, user, body);
  }

  /** Multipart with the picture in "file". */
  @StudioAccess('owner', 'brand', 'write')
  @Put('logo')
  @UseInterceptors(upload)
  async setLogo(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ): Promise<StudioBrandDto> {
    await this.limiter.attempt([{ key: `logo:${user.id}`, windowSeconds: 3600, maxAttempts: 30 }]);
    if (!file) {
      throw new AppError('validation_failed', 'Request validation failed', [
        { path: 'file', message: 'required' },
      ]);
    }
    return this.brand.setLogo(studio.studioId, user, file.buffer);
  }

  @StudioAccess('owner', 'brand', 'write')
  @Delete('logo')
  removeLogo(
    @ZodParams(studioParamsSchema) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<StudioBrandDto> {
    return this.brand.removeLogo(studio.studioId, user);
  }
}

/** What guest pages and a subdomain's sign-in page need before anybody is signed in. */
@Controller('public')
export class PublicBrandController {
  constructor(
    private readonly brand: BrandService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Feature('studioBranding')
  @Get('brand/:subdomain')
  async bySubdomain(
    @ZodParams(subdomainParamsSchema) params: z.output<typeof subdomainParamsSchema>,
    @Req() request: Request,
  ): Promise<BrandDto> {
    const ip = clientIp(request, this.config.internalApiSecret);
    await this.limiter.attempt([
      { key: `public-brand:${ip}`, windowSeconds: 900, maxAttempts: 1200 },
    ]);
    return this.brand.bySubdomain(params.subdomain);
  }

  @Public()
  @Feature('studioBranding')
  @Get('brand-logos/:fileId')
  async logo(
    @ZodParams(logoParamsSchema) params: z.output<typeof logoParamsSchema>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const data = await this.brand.logo(params.fileId);
    // A new upload gets a new id, so a copy never goes stale.
    response.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    return new StreamableFile(data, { type: 'image/png', length: data.length });
  }
}
