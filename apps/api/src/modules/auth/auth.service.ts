import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import type { MeResponse, registerSchema, SessionDto, UserDto } from '@wp/core/contracts/auth';
import { acceptanceSchema } from '@wp/core/contracts/legal-documents';
import { AppError } from '@wp/core/errors';
import { hashPassword, verifyPassword } from '@wp/core/password';
import { hashToken, randomSecret } from '@wp/core/tokens';
import { Prisma, type Db, type EmailTokenType, type User } from '@wp/db';
import type { z } from 'zod';
import { Csrf } from '../../access/csrf.js';
import { Sessions } from '../../access/sessions.js';
import type { AppConfig } from '../../config/env.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { Mailer } from '../../mail/mailer.js';
import { deviceLabel } from './device.js';

const toUserDto = (user: User): UserDto => ({
  id: user.id,
  email: user.email,
  name: user.name,
  locale: user.locale,
  emailVerified: user.emailVerifiedAt !== null,
});

@Injectable()
export class AuthService {
  private dummyHash: Promise<string> | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly mailer: Mailer,
    private readonly csrf: Csrf,
    private readonly sessions: Sessions,
  ) {}

  async me(user: User, sessionId: string): Promise<MeResponse> {
    const memberships = await this.db.studioMember.findMany({
      where: { userId: user.id },
      include: { studio: { select: { name: true, isVenue: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return {
      user: toUserDto(user),
      csrfToken: this.csrf.token('user', sessionId),
      studios: memberships.map((m) => ({
        id: m.studioId,
        name: m.studio.name,
        role: m.role,
        isVenue: m.studio.isVenue,
      })),
    };
  }

  private registrationDocuments(locale: Locale, acceptance: unknown) {
    const documents = this.config.legalDocuments;
    if (!documents) return {};
    if (acceptance == null) throw new AppError('terms_required');

    const shown = acceptanceSchema.safeParse(acceptance);
    const current = documents[locale];
    if (
      !shown.success ||
      shown.data.locale !== locale ||
      shown.data.termsVersion !== current.termsVersion ||
      shown.data.privacyVersion !== current.privacyVersion
    ) {
      throw new AppError('documents_changed');
    }
    return {
      termsAcceptedAt: new Date(),
      termsAcceptedLocale: locale,
      termsVersion: current.termsVersion,
      privacyNoticeVersion: current.privacyVersion,
    };
  }

  async register(input: z.output<typeof registerSchema>): Promise<User> {
    const documents = this.registrationDocuments(input.locale, input.acceptance);
    const passwordHash = await hashPassword(input.password);
    try {
      const user = await this.db.user.create({
        data: {
          email: input.email,
          name: input.name,
          locale: input.locale,
          passwordHash,
          ...documents,
        },
      });
      await this.sendVerification(user);
      return user;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError('email_taken');
      }
      throw error;
    }
  }

  async authenticate(email: string, password: string): Promise<User> {
    const user = await this.db.user.findUnique({ where: { email } });
    // Unknown addresses cost the same time as wrong passwords.
    this.dummyHash ??= hashPassword(randomSecret());
    const ok = await verifyPassword(password, user?.passwordHash ?? (await this.dummyHash));
    if (!user || !ok) throw new AppError('invalid_credentials');
    return user;
  }

  private async issueEmailToken(userId: string, type: EmailTokenType, minutes: number) {
    const token = randomSecret();
    await this.db.$transaction([
      // Only the newest link of a kind works.
      this.db.emailToken.updateMany({
        where: { userId, type, usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.db.emailToken.create({
        data: {
          userId,
          type,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + minutes * 60_000),
        },
      }),
    ]);
    return token;
  }

  /** Single use: of two parallel requests only one gets the user id. */
  private async consumeEmailToken(token: string, type: EmailTokenType): Promise<string> {
    const [used] = await this.db.emailToken.updateManyAndReturn({
      where: { tokenHash: hashToken(token), type, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
      select: { userId: true },
    });
    if (!used) throw new AppError('token_invalid');
    return used.userId;
  }

  async sendVerification(user: User): Promise<void> {
    if (user.emailVerifiedAt) return;
    const token = await this.issueEmailToken(user.id, 'verify', LIMITS.emailVerifyHours * 60);
    await this.mailer.sendTemplate('verifyEmail', user.email, user.locale, {
      name: user.name,
      url: `${this.config.webOrigin}/verify?token=${token}`,
    });
  }

  async verifyEmail(token: string): Promise<void> {
    const userId = await this.consumeEmailToken(token, 'verify');
    await this.db.user.updateMany({
      where: { id: userId, emailVerifiedAt: null },
      data: { emailVerifiedAt: new Date() },
    });
  }

  async forgotPassword(email: string): Promise<void> {
    const user = await this.db.user.findUnique({ where: { email } });
    if (!user) return;
    const token = await this.issueEmailToken(user.id, 'reset', LIMITS.passwordResetMinutes);
    await this.mailer.sendTemplate('resetPassword', user.email, user.locale, {
      name: user.name,
      url: `${this.config.webOrigin}/reset?token=${token}`,
    });
  }

  async resetPassword(token: string, password: string): Promise<void> {
    const passwordHash = await hashPassword(password);
    const userId = await this.consumeEmailToken(token, 'reset');
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    await this.db.$transaction([
      this.db.user.update({
        where: { id: userId },
        // Following the link proves ownership of the address.
        data: { passwordHash, emailVerifiedAt: user.emailVerifiedAt ?? new Date() },
      }),
      this.db.session.deleteMany({ where: { userId } }),
    ]);
  }

  /** Keeps the session making the change and ends every other one. */
  async changePassword(
    user: User,
    sessionId: string,
    { currentPassword, newPassword }: { currentPassword: string; newPassword: string },
  ): Promise<void> {
    // Not invalid_credentials: that answers 401, which a client may read as a lost session.
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      throw new AppError('validation_failed', 'Request validation failed', [
        { path: 'currentPassword', message: 'wrong_password' },
      ]);
    }
    const passwordHash = await hashPassword(newPassword);
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: user.id, passwordHash: user.passwordHash },
        data: { passwordHash },
      });
      // Changed by a reset or another session meanwhile.
      if (count === 0) throw new AppError('conflict');
      await this.sessions.destroyOthers(user.id, sessionId, tx);
      // A reset link already in the mailbox must not undo the change.
      await tx.emailToken.updateMany({
        where: { userId: user.id, type: 'reset', usedAt: null },
        data: { usedAt: new Date() },
      });
    });
  }

  async listSessions(userId: string, currentId: string): Promise<SessionDto[]> {
    const sessions = await this.sessions.list(userId);
    return sessions
      .map((session) => ({
        id: session.id,
        device: deviceLabel(session.userAgent),
        createdAt: session.createdAt.toISOString(),
        lastSeenAt: session.lastSeenAt.toISOString(),
        current: session.id === currentId,
      }))
      .sort((a, b) => Number(b.current) - Number(a.current));
  }

  async updateProfile(userId: string, data: { name?: string; locale?: Locale }): Promise<User> {
    return this.db.user.update({ where: { id: userId }, data });
  }
}
