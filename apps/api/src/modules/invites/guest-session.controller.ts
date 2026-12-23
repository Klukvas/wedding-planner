import { Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { exchangeTokenSchema, type GuestSessionDto } from '@wp/core/contracts/invites';
import { AppError } from '@wp/core/errors';
import { hashToken, LINK_TOKEN_PATTERN } from '@wp/core/tokens';
import type { Db } from '@wp/db';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { Public } from '../../access/decorators.js';
import { GuestSessions } from '../../access/guest-sessions.js';
import { clientIp } from '../../common/client-ip.js';
import { ZodBody } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG, DB } from '../../infra/tokens.js';

/**
 * Called by the web route handler of /i/{token}: the token goes in the body, so it never
 * appears in an API request log, and the answer sets the guest cookies.
 */
@Controller('public/guest-sessions')
export class GuestSessionController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly sessions: GuestSessions,
    private readonly limiter: RateLimiter,
  ) {}

  @Public()
  @Post()
  @HttpCode(200)
  async exchange(
    @ZodBody(exchangeTokenSchema) body: z.output<typeof exchangeTokenSchema>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<GuestSessionDto> {
    const ip = clientIp(request, this.config.internalApiSecret);
    // Strict for wrong tokens, generous for a venue full of guests behind one address.
    const attempt = await this.limiter.attempt([
      { key: `invite:${ip}`, windowSeconds: 900, maxFailures: 30, maxAttempts: 600 },
    ]);
    const invite = LINK_TOKEN_PATTERN.test(body.token)
      ? await this.db.inviteToken.findUnique({
          where: { tokenHash: hashToken(body.token) },
          include: {
            household: { select: { publicId: true, preferredLocale: true, deletedAt: true } },
            wedding: { select: { publicId: true, defaultLocale: true, locales: true } },
          },
        })
      : null;
    if (!invite) throw new AppError('token_invalid');
    // A real link that was withdrawn is not a guess.
    await attempt.succeed();
    const { household, wedding } = invite;
    if (invite.revokedAt || household.deletedAt) throw new AppError('link_revoked');

    await this.sessions.start(response, {
      id: invite.id,
      weddingId: invite.weddingId,
      weddingPublicId: wedding.publicId,
    });
    await this.db.inviteToken.update({
      where: { id: invite.id },
      data: { lastUsedAt: new Date() },
    });
    const preferred = household.preferredLocale;
    return {
      publicId: wedding.publicId,
      householdPublicId: household.publicId,
      locale: preferred && wedding.locales.includes(preferred) ? preferred : wedding.defaultLocale,
    };
  }
}
