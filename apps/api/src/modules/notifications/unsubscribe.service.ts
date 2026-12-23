import { Inject, Injectable } from '@nestjs/common';
import type { UnsubscribeDto } from '@wp/core/contracts/notifications';
import { AppError } from '@wp/core/errors';
import type { Db } from '@wp/db';
import type { AppConfig } from '../../config/env.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { readUnsubscribeToken } from '../../mail/unsubscribe.js';
import { PreferencesService } from './preferences.service.js';

@Injectable()
export class UnsubscribeService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly preferences: PreferencesService,
  ) {}

  /** A household folded into another one is followed to where its people are now. */
  private async household(householdId: string) {
    let id = householdId;
    for (let hop = 0; hop < 20; hop += 1) {
      const row = await this.db.household.findUnique({
        where: { id },
        include: { wedding: { select: { defaultLocale: true } } },
      });
      if (!row) break;
      if (!row.mergedIntoId) return row;
      id = row.mergedIntoId;
    }
    throw new AppError('token_invalid');
  }

  private target(token: string) {
    const target = readUnsubscribeToken(this.config, token);
    if (!target) throw new AppError('token_invalid');
    return target;
  }

  async info(token: string): Promise<UnsubscribeDto> {
    const target = this.target(token);
    if (target.kind === 'household') {
      const household = await this.household(target.householdId);
      return {
        kind: 'household',
        category: null,
        locale: household.preferredLocale ?? household.wedding.defaultLocale,
        unsubscribed: Boolean(household.emailOptOutAt),
      };
    }
    const user = await this.db.user.findUnique({ where: { id: target.userId } });
    if (!user) throw new AppError('token_invalid');
    return {
      kind: 'user',
      category: target.category,
      locale: user.locale,
      unsubscribed: !(await this.preferences.allows(user.id, target.category)),
    };
  }

  /** Safe to repeat: mail providers may call more than once. */
  async set(token: string, unsubscribed: boolean): Promise<UnsubscribeDto> {
    const target = this.target(token);
    if (target.kind === 'household') {
      const household = await this.household(target.householdId);
      // The wish is the address's: a split family sharing it must not keep writing to it.
      const sameAddress = {
        weddingId: household.weddingId,
        ...(household.email
          ? { OR: [{ id: household.id }, { email: household.email }] }
          : { id: household.id }),
      };
      await this.db.household.updateMany({
        where: unsubscribed ? { ...sameAddress, emailOptOutAt: null } : sameAddress,
        data: { emailOptOutAt: unsubscribed ? new Date() : null },
      });
    } else {
      await this.info(token);
      await this.preferences.set(target.userId, target.category, !unsubscribed);
    }
    return this.info(token);
  }
}
