import { Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { unsubscribeParamsSchema, type UnsubscribeDto } from '@wp/core/contracts/notifications';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { Public, SkipCsrf } from '../../access/decorators.js';
import { clientIp } from '../../common/client-ip.js';
import { ZodParams } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG } from '../../infra/tokens.js';
import { UnsubscribeService } from './unsubscribe.service.js';

type Params = z.output<typeof unsubscribeParamsSchema>;

/** No login: the signature in the address says which record it may change. */
@Controller('public/unsubscribe')
export class UnsubscribeController {
  constructor(
    private readonly unsubscribe: UnsubscribeService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async run<T>(request: Request, work: () => Promise<T>): Promise<T> {
    const ip = clientIp(request, this.config.internalApiSecret);
    const attempt = await this.limiter.attempt([
      { key: `unsubscribe:${ip}`, windowSeconds: 900, maxFailures: 30, maxAttempts: 600 },
    ]);
    const result = await work();
    await attempt.succeed();
    return result;
  }

  /** A person who opens the header link in a browser is sent to the page. */
  @Public()
  @Get(':token')
  async info(
    @ZodParams(unsubscribeParamsSchema) { token }: Params,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    if (request.headers.accept?.includes('text/html')) {
      response.redirect(303, `${this.config.webOrigin}/unsubscribe/${encodeURIComponent(token)}`);
      return;
    }
    response.json(await this.run(request, () => this.unsubscribe.info(token)));
  }

  /**
   * One-click unsubscribe (RFC 8058): mail providers post here without an Origin header or a
   * session, so the signed token is the whole authorization.
   */
  @Public()
  @SkipCsrf()
  @Post(':token')
  @HttpCode(200)
  off(
    @ZodParams(unsubscribeParamsSchema) { token }: Params,
    @Req() request: Request,
  ): Promise<UnsubscribeDto> {
    return this.run(request, () => this.unsubscribe.set(token, true));
  }

  @Public()
  @Post(':token/resubscribe')
  @HttpCode(200)
  on(
    @ZodParams(unsubscribeParamsSchema) { token }: Params,
    @Req() request: Request,
  ): Promise<UnsubscribeDto> {
    return this.run(request, () => this.unsubscribe.set(token, false));
  }
}
