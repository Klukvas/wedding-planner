import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { AppError, ERROR_STATUS, type ErrorBody, type ErrorCode } from '@wp/core/errors';
import { Prisma } from '@wp/db';
import type { Request, Response } from 'express';
import type { ErrorReporter } from '../providers/sentry.js';
import type { Logger } from './logger.js';

const BY_STATUS: Record<number, ErrorCode> = {
  400: 'bad_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_file',
  429: 'rate_limited',
  503: 'unavailable',
};

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2025') return new AppError('not_found');
    if (error.code === 'P2002') return new AppError('conflict');
    if (error.code === 'P2003') return new AppError('conflict');
  }
  // Errors of Nest itself and of the body parser carry an HTTP status.
  const status =
    error instanceof HttpException
      ? error.getStatus()
      : (error as { status?: number; statusCode?: number } | null)?.status;
  if (status && status >= 400 && status < 500) {
    return new AppError(BY_STATUS[status] ?? 'bad_request');
  }
  return new AppError('internal_error');
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  constructor(
    private readonly logger: Logger,
    private readonly reporter: ErrorReporter,
  ) {}

  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const appError = toAppError(error);
    if (appError.code === 'internal_error') {
      this.logger.error({ err: error, reqId: request.id }, 'Unhandled error');
      this.reporter.capture(error);
    }
    const body: ErrorBody = {
      error: {
        code: appError.code,
        message: appError.code === 'internal_error' ? 'Internal error' : appError.message,
        details: appError.details,
      },
    };
    const retryAfter = (appError.details as { retryAfter?: number } | undefined)?.retryAfter;
    if ((appError.code === 'rate_limited' || appError.code === 'unavailable') && retryAfter) {
      response.setHeader('Retry-After', String(retryAfter));
    }
    if (!response.headersSent) response.status(ERROR_STATUS[appError.code]).json(body);
  }
}
