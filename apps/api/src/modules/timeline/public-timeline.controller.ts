import { Controller, Get, Header, Inject, Req } from '@nestjs/common';
import { publicShareParamsSchema, type PublicTimelineDto } from '@wp/core/contracts/timeline';
import type { Request } from 'express';
import type { z } from 'zod';
import { Feature, Public } from '../../access/decorators.js';
import { clientIp } from '../../common/client-ip.js';
import { ZodParams } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG } from '../../infra/tokens.js';
import { SharesService } from './shares.service.js';

/** The path is one of those whose token the request log masks. */
@Feature('timeline')
@Controller('public/timeline-shares')
export class PublicTimelineController {
  constructor(
    private readonly shares: SharesService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  async open(
    @ZodParams(publicShareParamsSchema) { token }: z.output<typeof publicShareParamsSchema>,
    @Req() request: Request,
  ): Promise<PublicTimelineDto> {
    const ip = clientIp(request, this.config.internalApiSecret);
    const attempt = await this.limiter.attempt([
      { key: `timeline-share:${ip}`, windowSeconds: 600, maxAttempts: 600, maxFailures: 30 },
    ]);
    const timeline = await this.shares.open(token);
    await attempt.succeed();
    return timeline;
  }
}
