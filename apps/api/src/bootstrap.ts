import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { pinoHttp } from 'pino-http';
import { AppModule } from './app.module.js';
import { bodyAdmission } from './common/body-admission.js';
import { ErrorFilter } from './common/error.filter.js';
import { createLogger, NestPinoLogger, serializeRequest, type Logger } from './common/logger.js';
import { describeError } from './common/safe-error.js';
import { securityHeaders } from './common/security-headers.js';
import { BROWSER_REPORTS_PATH } from './modules/monitoring/browser-reports.controller.js';
import type { AppConfig } from './config/env.js';
import { requestContext } from './infra/log-context.js';
import { REPORTER } from './infra/tokens.js';
import type { ErrorReporter } from './providers/sentry.js';

export async function createApp(
  config: AppConfig,
  logger: Logger = createLogger(config.logLevel),
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config, logger), {
    logger: new NestPinoLogger(logger),
    rawBody: true,
    abortOnError: false,
  });
  configureApp(app, config, logger);
  return app;
}

/** Shared with the tests, so they exercise the same middleware as production. */
export function configureApp(app: NestExpressApplication, config: AppConfig, logger: Logger): void {
  app.disable('x-powered-by');
  app.use(
    pinoHttp({
      logger,
      genReqId: () => randomUUID(),
      serializers: {
        req: serializeRequest,
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
        // pino-http would otherwise replace the logger's serializer with the default one.
        err: describeError,
      },
      autoLogging: { ignore: (req) => req.url === '/api/v1/health' },
    }),
  );
  app.use(requestContext);
  app.use(securityHeaders(config.cookieSecure));
  // Before every parser, Nest's own form parser included: it is added later, at init.
  app.use(bodyAdmission(config.internalApiSecret));
  app.useBodyParser('json', { limit: '1mb' });
  // Outside the prefix the web proxy forwards, so no browser can reach it.
  app.setGlobalPrefix('api/v1', {
    exclude: [{ path: BROWSER_REPORTS_PATH, method: RequestMethod.POST }],
  });
  app.useGlobalFilters(new ErrorFilter(logger, app.get<ErrorReporter>(REPORTER)));
  app.enableShutdownHooks();
}
