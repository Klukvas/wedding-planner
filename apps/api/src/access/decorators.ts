import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { FeatureKey } from '@wp/config/features';
import type { Action, Section, StudioArea, StudioRole } from '@wp/core/policy';
import type { Request } from 'express';
import type { GuestContext, SessionContext, StudioContext, WeddingContext } from './types.js';

export type AccessRule =
  | { kind: 'public' }
  | { kind: 'authenticated' }
  | { kind: 'wedding'; section: Section; action: Action }
  | { kind: 'studio'; role: StudioRole; area: StudioArea; action: Action }
  | { kind: 'guest' };

export const ACCESS_KEY = 'wp:access';
export const SKIP_CSRF_KEY = 'wp:skip-csrf';
export const FEATURE_KEY = 'wp:feature';

const access = (rule: AccessRule) => SetMetadata(ACCESS_KEY, rule);

/** Every route carries exactly one of these; the guard refuses routes without one. */
export const Public = () => access({ kind: 'public' });
export const Authenticated = () => access({ kind: 'authenticated' });
/** The route must have a :weddingId parameter; nested ids are looked up within it. */
export const WeddingAccess = (section: Section, action: Action) =>
  access({ kind: 'wedding', section, action });
/** The route must have a :studioId parameter. */
export const StudioAccess = (role: StudioRole, area: StudioArea, action: Action) =>
  access({ kind: 'studio', role, area, action });
/** The route must have a :publicId parameter naming the wedding of the guest session. */
export const GuestAccess = () => access({ kind: 'guest' });

/** Only for requests authenticated by a signature over the body, such as webhooks. */
export const SkipCsrf = () => SetMetadata(SKIP_CSRF_KEY, true);

/** The route answers 404 while the release flag is off. */
export const Feature = (key: FeatureKey) => SetMetadata(FEATURE_KEY, key);

const fromRequest = <T>(pick: (request: Request) => T | undefined) =>
  createParamDecorator((_: unknown, context: ExecutionContext): T => {
    const value = pick(context.switchToHttp().getRequest<Request>());
    if (value === undefined) throw new Error('Route is missing the matching access decorator');
    return value;
  })();

export const CurrentSession = () => fromRequest<SessionContext>((r) => r.session);
export const CurrentWedding = () => fromRequest<WeddingContext>((r) => r.wedding);
export const CurrentStudio = () => fromRequest<StudioContext>((r) => r.studio);
export const CurrentGuest = () => fromRequest<GuestContext>((r) => r.guest);
