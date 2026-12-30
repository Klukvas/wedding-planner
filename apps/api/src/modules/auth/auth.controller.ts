import { Controller, Delete, Get, HttpCode, Inject, Patch, Post, Req, Res } from '@nestjs/common';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  sessionParamsSchema,
  updateProfileSchema,
  verifyEmailSchema,
  type MeResponse,
  type SessionDto,
} from '@wp/core/contracts/auth';
import type { LegalDocumentsDto } from '@wp/core/contracts/legal-documents';
import { AppError } from '@wp/core/errors';
import type { User } from '@wp/db';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { Cookies, CSRF_COOKIE, SESSION_COOKIE } from '../../access/cookies.js';
import { Authenticated, CurrentSession, Public } from '../../access/decorators.js';
import { Sessions } from '../../access/sessions.js';
import type { SessionContext } from '../../access/types.js';
import { clientIp } from '../../common/client-ip.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG } from '../../infra/tokens.js';
import { AuthService } from './auth.service.js';

const MINUTES_15 = 900;
const HOUR = 3600;

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: Sessions,
    private readonly cookies: Cookies,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private ip(request: Request): string {
    return clientIp(request, this.config.internalApiSecret);
  }

  private async startSession(
    request: Request,
    response: Response,
    user: User,
  ): Promise<MeResponse> {
    const session = await this.sessions.create(user.id, request.headers['user-agent']);
    const me = await this.auth.me(user, session.sessionId);
    this.cookies.set(response, SESSION_COOKIE, session.token, session.expiresAt);
    this.cookies.set(response, CSRF_COOKIE, me.csrfToken, session.expiresAt, false);
    return me;
  }

  @Public()
  @Get('documents')
  documents(): LegalDocumentsDto {
    const documents = this.config.legalDocuments;
    return documents ? { enabled: true, documents } : { enabled: false };
  }

  @Public()
  @Post('register')
  async register(
    @ZodBody(registerSchema) body: z.output<typeof registerSchema>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MeResponse> {
    await this.limiter.attempt([
      { key: `register:${this.ip(request)}`, windowSeconds: HOUR, maxAttempts: 30 },
    ]);
    return this.startSession(request, response, await this.auth.register(body));
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @ZodBody(loginSchema) body: z.output<typeof loginSchema>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MeResponse> {
    const ip = this.ip(request);
    // Strict per address and IP, so one attacker cannot lock the owner out from elsewhere;
    // the loose per-account cap bounds guessing spread over many addresses. The IP rule comes
    // first: once it refuses, made-up addresses no longer create keys.
    const attempt = await this.limiter.attempt([
      { key: `login:${ip}`, windowSeconds: MINUTES_15, maxFailures: 50, maxAttempts: 300 },
      { key: `login:${ip}:${body.email}`, windowSeconds: MINUTES_15, maxFailures: 10 },
      { key: `login-account:${body.email}`, windowSeconds: HOUR, maxFailures: 100 },
    ]);
    const user = await this.auth.authenticate(body.email, body.password);
    await attempt.succeed();
    return this.startSession(request, response, user);
  }

  @Authenticated()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @CurrentSession() session: SessionContext,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.sessions.destroy(session.sessionId);
    this.cookies.clear(response, SESSION_COOKIE);
    this.cookies.clear(response, CSRF_COOKIE, false);
  }

  @Public()
  @Post('verify')
  @HttpCode(204)
  async verify(
    @ZodBody(verifyEmailSchema) body: z.output<typeof verifyEmailSchema>,
    @Req() request: Request,
  ): Promise<void> {
    const attempt = await this.limiter.attempt([
      { key: `verify:${this.ip(request)}`, windowSeconds: MINUTES_15, maxFailures: 20 },
    ]);
    await this.auth.verifyEmail(body.token);
    await attempt.succeed();
  }

  @Authenticated()
  @Post('resend-verification')
  @HttpCode(204)
  async resend(@CurrentSession() session: SessionContext): Promise<void> {
    await this.limiter.attempt([
      { key: `resend:${session.user.id}`, windowSeconds: HOUR, maxAttempts: 5 },
    ]);
    await this.auth.sendVerification(session.user);
  }

  @Public()
  @Post('forgot')
  @HttpCode(204)
  async forgot(
    @ZodBody(forgotPasswordSchema) body: z.output<typeof forgotPasswordSchema>,
    @Req() request: Request,
  ): Promise<void> {
    await this.limiter.attempt([
      { key: `forgot:${this.ip(request)}`, windowSeconds: HOUR, maxAttempts: 20 },
    ]);
    // Over the per-address limit nothing is sent, and the answer stays the same.
    const allowed = await this.limiter.tryConsume([
      { key: `forgot:${body.email}`, windowSeconds: HOUR, maxAttempts: 5 },
    ]);
    if (allowed) await this.auth.forgotPassword(body.email);
  }

  @Public()
  @Post('reset')
  @HttpCode(204)
  async reset(
    @ZodBody(resetPasswordSchema) body: z.output<typeof resetPasswordSchema>,
    @Req() request: Request,
  ): Promise<void> {
    const attempt = await this.limiter.attempt([
      { key: `reset:${this.ip(request)}`, windowSeconds: MINUTES_15, maxFailures: 20 },
    ]);
    await this.auth.resetPassword(body.token, body.password);
    await attempt.succeed();
  }

  @Authenticated()
  @Post('password')
  @HttpCode(204)
  async changePassword(
    @CurrentSession() { user, sessionId }: SessionContext,
    @ZodBody(changePasswordSchema) body: z.output<typeof changePasswordSchema>,
  ): Promise<void> {
    // A stolen session must not be a way to guess the password.
    const attempt = await this.limiter.attempt([
      { key: `password:${user.id}`, windowSeconds: MINUTES_15, maxFailures: 10 },
    ]);
    await this.auth.changePassword(user, sessionId, body);
    await attempt.succeed();
  }

  @Authenticated()
  @Get('sessions')
  async listSessions(
    @CurrentSession() { user, sessionId }: SessionContext,
  ): Promise<{ sessions: SessionDto[] }> {
    return { sessions: await this.auth.listSessions(user.id, sessionId) };
  }

  /** Signs out everywhere else. */
  @Authenticated()
  @Delete('sessions')
  @HttpCode(204)
  async revokeOthers(@CurrentSession() { user, sessionId }: SessionContext): Promise<void> {
    await this.sessions.destroyOthers(user.id, sessionId);
  }

  @Authenticated()
  @Delete('sessions/:sessionId')
  @HttpCode(204)
  async revokeSession(
    @ZodParams(sessionParamsSchema) { sessionId }: z.output<typeof sessionParamsSchema>,
    @CurrentSession() current: SessionContext,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    if (!(await this.sessions.destroyOwn(current.user.id, sessionId))) {
      throw new AppError('not_found');
    }
    if (sessionId === current.sessionId) {
      this.cookies.clear(response, SESSION_COOKIE);
      this.cookies.clear(response, CSRF_COOKIE, false);
    }
  }

  @Authenticated()
  @Get('me')
  me(@CurrentSession() session: SessionContext): Promise<MeResponse> {
    return this.auth.me(session.user, session.sessionId);
  }

  @Authenticated()
  @Patch('me')
  async updateMe(
    @CurrentSession() session: SessionContext,
    @ZodBody(updateProfileSchema) body: z.output<typeof updateProfileSchema>,
  ): Promise<MeResponse> {
    const user = await this.auth.updateProfile(session.user.id, body);
    return this.auth.me(user, session.sessionId);
  }
}
