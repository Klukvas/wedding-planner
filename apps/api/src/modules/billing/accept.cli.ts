/**
 * `node dist/modules/billing/accept.cli.js <payment id | request id | order id>`: the operator
 * accepts a held payment, and the buyer gets what was ordered.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadRootEnv } from '@wp/config/paths';
import { AppError } from '@wp/core/errors';
import { createLogger, NestPinoLogger } from '../../common/logger.js';
import { loadConfig } from '../../config/env.js';
import { WorkerModule } from '../../worker.module.js';
import { Reconciliation } from './reconcile.js';

loadRootEnv();
const reference = process.argv[2];
if (!reference) throw new Error('Usage: accept.cli <payment id | request id | order id>');

const config = loadConfig();
if (config.payments.driver === 'off') {
  console.error('Cannot accept a payment while sales are disabled.');
  process.exit(1);
}
const logger = createLogger(config.logLevel);
const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(config, logger), {
  logger: new NestPinoLogger(logger),
  abortOnError: false,
});
try {
  const { payment, started } = await app.get(Reconciliation).accept(reference);
  const { id, planKey, refundDue } = payment;
  console.log(`Accepted payment ${id} (${planKey})`);
  if (refundDue) console.log('It was bought twice: refund it at the provider after all.');
  if (!started) console.log('The subscription starts with the next daily reconciliation.');
} catch (error) {
  if (!(error instanceof AppError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
