import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '@wp/core/errors';
import { EXPECTED_USER_HEADER, SERVER_RENDER_HEADER } from '@wp/core/http';
import { decide, decideStudio, type Decision } from '@wp/core/policy';
import type { FeatureKey } from '@wp/config/features';
import type { Request, Response } from 'express';
import type { Logger } from '../common/logger.js';
import type { AppConfig } from '../config/env.js';
import { CONFIG, LOGGER } from '../infra/tokens.js';
import { Cookies, CSRF_COOKIE, guestCookie, SESSION_COOKIE } from './cookies.js';
import { Csrf } from './csrf.js';
import { ACCESS_KEY, FEATURE_KEY, SKIP_CSRF_KEY, type AccessRule } from './decorators.js';
import { GuestSessions } from './guest-sessions.js';
import { Sessions } from './sessions.js';
import type { SessionContext } from './types.js';
import { WeddingAccessService } from './wedding-access.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function enforce(decision: Decision): void {
  if (decision.allowed) return;
  if (decision.reason === 'no_access') throw new AppError('not_found');
  throw new AppError(decision.reason === 'read_only' ? 'read_only' : 'forbidden');
}

function param(request: Request, name: string): string {
  const value = request.params[name];
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new AppError('not_found');
  }
  return value;
}

/** Global, fail closed: origin and CSRF checks, authentication, then authorization. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: Sessions,
    private readonly guests: GuestSessions,
    private readonly weddings: WeddingAccessService,
    private readonly cookies: Cookies,
    private readonly csrf: Csrf,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_KEY, targets);
    if (!rule) {
      this.logger.error({ handler: context.getHandler().name }, 'Route without access rule');
      throw new AppError('forbidden');
    }
    const feature = this.reflector.getAllAndOverride<FeatureKey | undefined>(FEATURE_KEY, targets);
    if (feature && !this.config.features[feature]) throw new AppError('not_found');

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const mutating = !SAFE_METHODS.has(request.method);
    const skipCsrf = this.reflector.getAllAndOverride<boolean>(SKIP_CSRF_KEY, targets);
    if (mutating && !skipCsrf && !this.csrf.isAllowedOrigin(request.headers.origin)) {
      throw new AppError('csrf_failed', 'Origin is not allowed');
    }

    switch (rule.kind) {
      case 'public':
        return true;
      case 'guest': {
        const publicId = param(request, 'publicId');
        const token = this.cookies.read(request, guestCookie(publicId));
        const guest = token ? await this.guests.resolve(token, publicId) : null;
        if (!guest) throw new AppError('unauthenticated');
        if (mutating && !this.csrf.matches(request, 'guest', guest.sessionId)) {
          throw new AppError('csrf_failed');
        }
        request.guest = guest;
        return true;
      }
      default: {
        const session = await this.authenticate(request, http.getResponse<Response>(), mutating);
        request.session = session;
        if (rule.kind === 'wedding') {
          const wedding = await this.weddings.load(param(request, 'weddingId'), session.user.id);
          if (!wedding) throw new AppError('not_found');
          enforce(decide(wedding.facts, rule.section, rule.action));
          request.wedding = wedding;
        }
        if (rule.kind === 'studio') {
          const studio = await this.weddings.loadStudio(
            param(request, 'studioId'),
            session.user.id,
          );
          if (!studio) throw new AppError('not_found');
          if (rule.role === 'owner' && studio.role !== 'owner') throw new AppError('forbidden');
          enforce(decideStudio(studio, rule.area, rule.action));
          request.studio = studio;
        }
        return true;
      }
    }
  }

  private async authenticate(
    request: Request,
    response: Response,
    mutating: boolean,
  ): Promise<SessionContext> {
    const token = this.cookies.read(request, SESSION_COOKIE);
    const slide = !request.headers[SERVER_RENDER_HEADER];
    const expectedUserId = request.get(EXPECTED_USER_HEADER);
    const session = token ? await this.sessions.resolve(token, { slide, expectedUserId }) : null;
    if (!token || !session) throw new AppError('unauthenticated');
    if (mutating && !this.csrf.matches(request, 'user', session.sessionId)) {
      throw new AppError('csrf_failed');
    }
    if (session.refreshedExpiry) {
      this.cookies.set(response, SESSION_COOKIE, token, session.refreshedExpiry);
      this.cookies.set(
        response,
        CSRF_COOKIE,
        this.csrf.token('user', session.sessionId),
        session.refreshedExpiry,
        false,
      );
    }
    return { sessionId: session.sessionId, user: session.user };
  }
}
