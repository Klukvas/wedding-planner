import { Controller, Get, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import {
  finderSearchSchema,
  finderSlugSchema,
  type FinderInfoDto,
  type FinderResultDto,
} from '@wp/core/contracts/finder';
import type { Request } from 'express';
import { z } from 'zod';
import { Public } from '../../access/decorators.js';
import { clientIp } from '../../common/client-ip.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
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

  /** A venue shares one address, so only searches that find nobody are limited strictly. */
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
    const attempt = await this.limiter.attempt([
      { key: `finder:ip:${ip}`, windowSeconds: 600, maxAttempts: 300, maxFailures: 40 },
      { key: `finder:slug:${slug}`, windowSeconds: 3600, maxAttempts: 2000, maxFailures: 400 },
    ]);
    const result = await this.finder.search(slug, body.q);
    if (result.matches.length > 0) await attempt.succeed();
    return result;
  }
}
