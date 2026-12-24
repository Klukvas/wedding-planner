import { Controller, Get, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import {
  finderSearchSchema,
  finderSlugSchema,
  type FinderInfoDto,
  type FinderResultDto,
  type FinderSettingsDto,
} from '@wp/core/contracts/finder';
import { AppError } from '@wp/core/errors';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentWedding, Public, WeddingAccess } from '../../access/decorators.js';
import type { WeddingContext } from '../../access/types.js';
import { clientIp } from '../../common/client-ip.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter, type Attempt } from '../../infra/rate-limiter.js';
import { CONFIG } from '../../infra/tokens.js';
import { FinderService } from './finder.service.js';

const slugParams = z.object({ slug: finderSlugSchema });
type SlugParams = z.output<typeof slugParams>;

@Controller('public/finder')
export class FinderController {
  constructor(
    private readonly finder: FinderService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Get(':slug')
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  async info(
    @ZodParams(slugParams) { slug }: SlugParams,
    @Req() request: Request,
  ): Promise<FinderInfoDto> {
    const ip = clientIp(request, this.config.internalApiSecret);
    await this.limiter.attempt([
      { key: `finder-page:${ip}`, windowSeconds: 600, maxAttempts: 600 },
    ]);
    return this.finder.info(slug);
  }

  /**
   * A venue shares one address, so only searches that find nobody are limited strictly. The
   * strict limit is per address and wedding. What all addresses together do to one wedding
   * never refuses anyone: past it, only whole names are found.
   */
  @Public()
  @Post(':slug/search')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  async search(
    @ZodParams(slugParams) { slug }: SlugParams,
    @ZodBody(finderSearchSchema) body: z.output<typeof finderSearchSchema>,
    @Req() request: Request,
  ): Promise<FinderResultDto> {
    const ip = clientIp(request, this.config.internalApiSecret);
    const own = await this.limiter.attempt([
      // Every wedding together, so that addresses of weddings cannot be tried without end.
      { key: `finder:ip:${ip}`, windowSeconds: 600, maxAttempts: 900 },
      { key: `finder:ip:${ip}:${slug}`, windowSeconds: 600, maxAttempts: 300, maxFailures: 40 },
    ]);
    const shared = await this.weddingWide(slug);
    const result = await this.finder.search(slug, body.q, new Date(), {
      exactOnly: shared === null,
    });
    if (result.matches.length > 0) {
      await own.succeed();
      await shared?.succeed();
    }
    return result;
  }

  /** Null once the wedding as a whole is searched more than its guests would. */
  private async weddingWide(slug: string): Promise<Attempt | null> {
    try {
      return await this.limiter.attempt([
        { key: `finder:slug:${slug}`, windowSeconds: 3600, maxAttempts: 6000, maxFailures: 600 },
      ]);
    } catch (error) {
      if (error instanceof AppError && error.code === 'rate_limited') return null;
      throw error;
    }
  }
}

@Controller('weddings/:weddingId/finder')
export class FinderSettingsController {
  constructor(private readonly finder: FinderService) {}

  /** The finder itself is switched in the wedding settings. */
  @WeddingAccess('settings', 'read')
  @Get()
  settings(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() { wedding }: WeddingContext,
  ): Promise<FinderSettingsDto> {
    return this.finder.settings(wedding);
  }
}
