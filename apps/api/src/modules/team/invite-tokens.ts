/** Writing and mailing invitations. The secret leaves only in the e-mail; the row keeps a hash. */
import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { AppError } from '@wp/core/errors';
import { hashToken, randomSecret } from '@wp/core/tokens';
import type { Prisma, TeamInvite, User } from '@wp/db';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG } from '../../infra/tokens.js';

const HOUR = 3600;
const DAY_MS = 86_400_000;

export interface Issued {
  invite: TeamInvite;
  url: string;
}

@Injectable()
export class InviteTokens {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly limiter: RateLimiter,
  ) {}

  /** Inviting sends mail in the product's name, so it takes a confirmed address and is limited. */
  async assertMayInvite(user: User, email: string): Promise<void> {
    if (!user.emailVerifiedAt) throw new AppError('email_not_verified');
    if (email === user.email) {
      throw new AppError('validation_failed', 'Request validation failed', [
        { path: 'email', message: 'own_email' },
      ]);
    }
    await this.limiter.attempt([
      { key: `invite:user:${user.id}`, windowSeconds: HOUR, maxAttempts: 40 },
      { key: `invite:to:${email}`, windowSeconds: HOUR, maxAttempts: 6 },
    ]);
  }

  /**
   * Creates the invitation, or renews `existing` with a new secret, which ends the old link:
   * one person has one working link.
   */
  async write(
    tx: Prisma.TransactionClient,
    existing: TeamInvite | undefined,
    data: Omit<Prisma.TeamInviteUncheckedCreateInput, 'tokenHash' | 'expiresAt'>,
  ): Promise<Issued> {
    const token = randomSecret();
    const fields = {
      ...data,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + LIMITS.teamInviteDays * DAY_MS),
    };
    const invite = existing
      ? await tx.teamInvite.update({ where: { id: existing.id }, data: fields })
      : await tx.teamInvite.create({ data: fields });
    // The /join/ path is masked in logs (core/mask).
    return { invite, url: `${this.config.webOrigin}/join/${token}` };
  }
}
