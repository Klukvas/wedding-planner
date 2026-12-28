import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { AppError } from '@wp/core/errors';
import { hashToken, randomSecret } from '@wp/core/tokens';
import type { Db, DbClient } from '@wp/db';
import { DB } from '../infra/tokens.js';
import type { SessionContext } from './types.js';

const DAY_MS = 86_400_000;

export interface ResolvedSession extends SessionContext {
  /** Set when the sliding expiry moved and the cookie should be sent again. */
  refreshedExpiry?: Date;
}

@Injectable()
export class Sessions {
  constructor(@Inject(DB) private readonly db: Db) {}

  private expiry(): Date {
    return new Date(Date.now() + LIMITS.sessionDays * DAY_MS);
  }

  async create(userId: string, userAgent?: string) {
    const token = randomSecret();
    const session = await this.db.session.create({
      data: {
        userId,
        tokenHash: hashToken(token),
        userAgent: userAgent?.slice(0, 200),
        expiresAt: this.expiry(),
      },
    });
    return { token, sessionId: session.id, expiresAt: session.expiresAt };
  }

  /** `slide: false` for callers that cannot deliver the renewed cookie to the browser. */
  async resolve(
    token: string,
    { slide = true, expectedUserId }: { slide?: boolean; expectedUserId?: string } = {},
  ): Promise<ResolvedSession | null> {
    const session = await this.db.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: true },
    });
    if (!session || session.expiresAt.getTime() <= Date.now()) return null;
    // A retry from an old tab must not extend the next account's session.
    if (expectedUserId !== undefined && expectedUserId !== session.userId) {
      throw new AppError('unauthenticated', undefined, { reason: 'wrong_account' });
    }
    const resolved: ResolvedSession = { sessionId: session.id, user: session.user };
    // Writing once a day is enough for a 30 day sliding window.
    if (slide && Date.now() - session.lastSeenAt.getTime() > DAY_MS) {
      resolved.refreshedExpiry = this.expiry();
      await this.db.session.updateMany({
        where: { id: session.id },
        data: { lastSeenAt: new Date(), expiresAt: resolved.refreshedExpiry },
      });
    }
    return resolved;
  }

  async destroy(sessionId: string): Promise<void> {
    await this.db.session.deleteMany({ where: { id: sessionId } });
  }

  /** Sessions that still work, most recently used first. */
  list(userId: string) {
    return this.db.session.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
      select: { id: true, userAgent: true, createdAt: true, lastSeenAt: true },
    });
  }

  /** false when the user has no such session, so foreign ids look like missing ones. */
  async destroyOwn(userId: string, sessionId: string): Promise<boolean> {
    const { count } = await this.db.session.deleteMany({ where: { id: sessionId, userId } });
    return count > 0;
  }

  async destroyOthers(userId: string, keepSessionId: string, client: DbClient = this.db) {
    await client.session.deleteMany({ where: { userId, id: { not: keepSessionId } } });
  }
}
