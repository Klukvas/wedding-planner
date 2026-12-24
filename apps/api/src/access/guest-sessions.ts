import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { AppError } from '@wp/core/errors';
import { hashToken, randomSecret } from '@wp/core/tokens';
import type { Db } from '@wp/db';
import type { Response } from 'express';
import { DB } from '../infra/tokens.js';
import { Cookies, guestCookie, guestCsrfCookie } from './cookies.js';
import { Csrf } from './csrf.js';
import type { GuestContext } from './types.js';

@Injectable()
export class GuestSessions {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly cookies: Cookies,
    private readonly csrf: Csrf,
  ) {}

  /** Called after an invite token was verified: sets the per-wedding guest cookies. */
  async start(
    response: Response,
    invite: { id: string; weddingId: string; weddingPublicId: string },
  ): Promise<void> {
    const token = randomSecret();
    const expiresAt = new Date(Date.now() + LIMITS.guestSessionDays * 86_400_000);
    const session = await this.db.guestSession.create({
      data: {
        weddingId: invite.weddingId,
        inviteTokenId: invite.id,
        tokenHash: hashToken(token),
        expiresAt,
      },
    });
    this.cookies.set(response, guestCookie(invite.weddingPublicId), token, expiresAt);
    this.cookies.set(
      response,
      guestCsrfCookie(invite.weddingPublicId),
      this.csrf.token('guest', session.id),
      expiresAt,
      false,
    );
  }

  /**
   * The household comes from the invite token on every request: revoking or reissuing the
   * link ends the session, and a merged household follows its token.
   */
  async resolve(token: string, weddingPublicId: string): Promise<GuestContext | null> {
    const session = await this.db.guestSession.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        wedding: { select: { publicId: true } },
        inviteToken: { include: { household: { select: { publicId: true, deletedAt: true } } } },
      },
    });
    if (!session || session.expiresAt.getTime() <= Date.now()) return null;
    if (session.wedding.publicId !== weddingPublicId) return null;
    const { inviteToken } = session;
    if (inviteToken.revokedAt || inviteToken.household.deletedAt) {
      throw new AppError('link_revoked');
    }
    return {
      sessionId: session.id,
      weddingId: session.weddingId,
      weddingPublicId,
      householdId: inviteToken.householdId,
      householdPublicId: inviteToken.household.publicId,
      inviteTokenId: inviteToken.id,
    };
  }
}
