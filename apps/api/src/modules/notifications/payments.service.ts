/** Vendor payments: three days before they are due and on the day. */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { isMailDaytime } from '@wp/core/delivery';
import { formatMoney, money } from '@wp/core/money';
import { addDays, fromDbDate, isArchived, resolveLocal, toDbDate, todayIn } from '@wp/core/time';
import type { Db } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import type { AppConfig } from '../../config/env.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { CONFIG, DB, LOGGER } from '../../infra/tokens.js';
import { paymentEmail } from '../../mail/templates.js';
import { TeamMail } from './team-mail.js';

export const PAYMENT_NOTICE_DAYS = 3;

@Injectable()
export class PaymentNoticeService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly cron: CronRegistry,
    private readonly team: TeamMail,
  ) {}

  onModuleInit(): void {
    this.cron.register('payment-due', (now, signal) => this.scan(now, signal));
  }

  async scan(now: Date, signal?: AbortSignal): Promise<void> {
    if (!this.config.features.budget) return;
    const utcToday = todayIn('UTC', now);
    const payments = await this.db.vendorPayment.findMany({
      where: {
        status: 'planned',
        dueDate: {
          gte: toDbDate(addDays(utcToday, -1)),
          lte: toDbDate(addDays(utcToday, PAYMENT_NOTICE_DAYS + 1)),
        },
      },
      include: { wedding: true, vendor: { select: { name: true } } },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
    });
    for (const payment of payments) {
      if (signal?.aborted) return;
      const { wedding } = payment;
      const { timezone } = wedding;
      if (isArchived(fromDbDate(wedding.date), timezone, now)) continue;
      if (!isMailDaytime(now, timezone)) continue;
      const due = fromDbDate(payment.dueDate);
      const today = todayIn(timezone, now);
      const isToday = today === due;
      if (!isToday && !(today < due && today >= addDays(due, -PAYMENT_NOTICE_DAYS))) continue;
      const noticeDate = isToday ? due : addDays(due, -PAYMENT_NOTICE_DAYS);
      // A date that had passed when the payment was entered is not news.
      if (payment.createdAt > resolveLocal(noticeDate, '10:00', timezone)) continue;

      for (const recipient of await this.team.recipients(wedding.id)) {
        try {
          await this.team.send(recipient, {
            weddingId: wedding.id,
            category: 'payments',
            key: (userId) => `payment:${payment.id}:${due}:${isToday ? 0 : 3}:${userId}`,
            build: (envelope, unsubscribeUrl) =>
              paymentEmail(envelope, {
                today: isToday,
                vendor: payment.vendor.name,
                amount: formatMoney(money(payment.amountMinor, wedding.currency), envelope.locale),
                dueDate: due,
                url: `${this.config.webOrigin}/app/w/${wedding.id}/budget`,
                unsubscribeUrl,
              }),
          });
        } catch (error) {
          this.logger.error({ err: error, weddingId: wedding.id }, 'Payment notice was not sent');
        }
      }
    }
  }
}
