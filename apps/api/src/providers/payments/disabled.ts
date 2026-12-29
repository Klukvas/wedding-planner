import { AppError } from '@wp/core/errors';
import { salesDisabled, type PaymentProvider } from './payments.js';

const refuse = (): Promise<never> => Promise.reject(salesDisabled());

export class DisabledPayments implements PaymentProvider {
  readonly name = 'off';
  readonly mode = null;

  readonly createCheckout = refuse;
  readonly cancelSubscription = refuse;
  readonly changeSubscription = refuse;
  readonly customerPortalUrl = refuse;
  readonly getSubscription = refuse;
  readonly cancelImmediately = refuse;
  readonly transactionPage = refuse;
  readonly getCheckout = refuse;
  readonly listSubscriptions = refuse;

  parseWebhook(): never {
    throw new AppError('not_found');
  }
}
