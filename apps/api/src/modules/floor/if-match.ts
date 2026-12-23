import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { AppError } from '@wp/core/errors';
import type { Request } from 'express';

/** The revision the caller last saw; a change without it would silently overwrite. */
export const IfMatch = () =>
  createParamDecorator((_: unknown, context: ExecutionContext): number => {
    const header = context.switchToHttp().getRequest<Request>().headers['if-match'];
    const match = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header ?? '');
    if (!match) {
      throw new AppError('validation_failed', 'If-Match is required', [
        { path: 'If-Match', message: 'required' },
      ]);
    }
    return Number(match[1]);
  })();
