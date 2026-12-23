import { Inject, Injectable } from '@nestjs/common';
import type { UnsubscribeDto } from '@wp/core/contracts/notifications';
import { AppError } from '@wp/core/errors';
import type { Db } from '@wp/db';
import type { AppConfig } from '../../config/env.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { addressHash, readUnsubscribeToken } from '../../mail/unsubscribe.js';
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

  /**
   * The households that still use the address the link was mailed to. Somebody who got a
   * mistyped mail must not be able to silence the corrected address.
   */
  private async sharing(weddingId: string, hash: string) {
    const rows = await this.db.household.findMany({
      where: { weddingId, email: { not: null } },
      select: { id: true, email: true, emailOptOutAt: true, deletedAt: true },
    });
    return rows.filter((row) => addressHash(row.email!) === hash);
  }

  async info(token: string): Promise<UnsubscribeDto> {
    const target = this.target(token);
    if (target.kind === 'household') {
      const household = await this.household(target.householdId);
      const current = (await this.sharing(household.weddingId, target.addressHash)).filter(
        (row) => !row.deletedAt,
      );
      return {
        kind: 'household',
        category: null,
        locale: household.preferredLocale ?? household.wedding.defaultLocale,
        // Nobody left with the address means nothing will be sent to it.
        unsubscribed: current.every((row) => row.emailOptOutAt),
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
      const sharing = await this.sharing(household.weddingId, target.addressHash);
      const ids = sharing.map((row) => row.id);
      await this.db.household.updateMany({
        where: { id: { in: ids }, ...(unsubscribed ? { emailOptOutAt: null } : {}) },
        data: { emailOptOutAt: unsubscribed ? new Date() : null },
      });
    } else {
      await this.info(token);
      await this.preferences.set(target.userId, target.category, !unsubscribed);
    }
    return this.info(token);
  }
}
