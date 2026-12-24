import { Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import {
  acceptInviteSchema,
  invitePreviewSchema,
  type AcceptInviteDto,
  type InvitePreviewDto,
} from '@wp/core/contracts/team';
import type { Request } from 'express';
import type { z } from 'zod';
import { Authenticated, CurrentSession, Public } from '../../access/decorators.js';
import type { SessionContext } from '../../access/types.js';
import { clientIp } from '../../common/client-ip.js';
import { ZodBody } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG } from '../../infra/tokens.js';
import { InvitesAcceptService } from './invites.service.js';

const MINUTES_15 = 900;

/** The token travels in the body, so it never appears in an API access log. */
@Controller('team-invites')
export class TeamInvitesController {
  constructor(
    private readonly invites: InvitesAcceptService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Post('preview')
  @HttpCode(200)
  async preview(
    @ZodBody(invitePreviewSchema) body: z.output<typeof invitePreviewSchema>,
    @Req() request: Request,
  ): Promise<InvitePreviewDto> {
    const ip = clientIp(request, this.config.internalApiSecret);
    const attempt = await this.limiter.attempt([
      { key: `join:${ip}`, windowSeconds: MINUTES_15, maxFailures: 20, maxAttempts: 300 },
    ]);
    const preview = await this.invites.preview(body.token);
    await attempt.succeed();
    return preview;
  }

  @Authenticated()
  @Post('accept')
  @HttpCode(200)
  async accept(
    @CurrentSession() { user }: SessionContext,
    @ZodBody(acceptInviteSchema) body: z.output<typeof acceptInviteSchema>,
  ): Promise<AcceptInviteDto> {
    const attempt = await this.limiter.attempt([
      { key: `join-accept:${user.id}`, windowSeconds: MINUTES_15, maxFailures: 20 },
    ]);
    const accepted = await this.invites.accept(user, body.token, body.studioId);
    await attempt.succeed();
    return accepted;
  }
}
