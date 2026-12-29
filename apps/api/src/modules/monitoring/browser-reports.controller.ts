import { Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { INTERNAL_AUTH_HEADER, INTERNAL_IP_HEADER } from '@wp/config/runtime';
import { AppError } from '@wp/core/errors';
import { safeEqual } from '@wp/core/tokens';
import type { Request } from 'express';
import { Public } from '../../access/decorators.js';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG } from '../../infra/tokens.js';

export const BROWSER_REPORTS_PATH = 'internal/browser-reports';
/** One counter for the whole app, shared by every instance through Redis. */
export const BROWSER_REPORTS_KEY = 'browser-reports:day';

/**
 * Hands out the daily slots for browser error reports. Only the web server may ask: the path is
 * outside the public `/api/` prefix the proxy forwards, and the proxy adds the client address to
 * everything it forwards, which the web server's own call never carries. Nothing about the
 * report reaches this service.
 */
@Controller('internal')
export class BrowserReportsController {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly limiter: RateLimiter,
  ) {}

  @Public()
  @Post('browser-reports')
  @HttpCode(204)
  async slot(@Req() request: Request): Promise<void> {
    const auth = request.headers[INTERNAL_AUTH_HEADER];
    const fromWebServer =
      typeof auth === 'string' &&
      safeEqual(auth, this.config.internalApiSecret) &&
      request.headers[INTERNAL_IP_HEADER] === undefined;
    if (!fromWebServer) throw new AppError('not_found');
    // A day is 24 hours from the first counted report; Redis expires the counter by itself.
    const allowed = await this.limiter.tryConsume([
      { key: BROWSER_REPORTS_KEY, windowSeconds: 86_400, maxAttempts: LIMITS.browserReportsPerDay },
    ]);
    if (!allowed) throw new AppError('rate_limited', 'Daily report limit reached');
  }
}
