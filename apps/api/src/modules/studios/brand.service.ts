import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  BrandDto,
  StudioBrandDto,
  SubdomainAvailabilityDto,
  updateBrandSchema,
} from '@wp/core/contracts/studio';
import { checkAccent } from '@wp/core/brand/color';
import { subdomainProblem } from '@wp/core/brand/subdomain';
import { AppError } from '@wp/core/errors';
import { Prisma, type Db, type Studio, type User } from '@wp/db';
import type { z } from 'zod';
import type { Logger } from '../../common/logger.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { heavyWork } from '../../infra/heavy-work.js';
import { Plans } from '../../infra/plans.js';
import {
  abandonUpload,
  activateUpload,
  briefly,
  pendingUpload,
  upload,
} from '../../infra/stored-files.js';
import { CONFIG, DB, LOGGER } from '../../infra/tokens.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { logoUrl, neutralBrand, studioBrand, type BrandContext } from './brand.js';
import { encodeLogo } from './logo.js';

const invalid = (path: string, message: string, extra: object = {}) =>
  new AppError('validation_failed', 'Request validation failed', [{ path, message, ...extra }]);

@Injectable()
export class BrandService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  private get context(): BrandContext {
    return { db: this.db, plans: this.plans, config: this.config };
  }

  async get(studioId: string): Promise<StudioBrandDto> {
    const studio = await this.db.studio.findUniqueOrThrow({ where: { id: studioId } });
    return this.describe(studio);
  }

  private async describe(studio: Studio): Promise<StudioBrandDto> {
    const plan = await this.plans.forStudio(studio.id);
    return {
      accentColor: studio.accentColor,
      logoUrl: logoUrl(studio.logoFileId),
      subdomain: studio.subdomain,
      available: plan?.features.studioBranding ?? false,
      domain: this.config.brand.domain,
      effective: await studioBrand(this.context, studio),
    };
  }

  async update(
    studioId: string,
    user: User,
    input: z.output<typeof updateBrandSchema>,
  ): Promise<StudioBrandDto> {
    const { accentColor, subdomain } = input;
    // Clearing a value is always possible; setting one is part of the plan.
    if (accentColor || subdomain) {
      await this.plans.assertStudioFeature(studioId, 'studioBranding');
    }
    if (accentColor) {
      const check = checkAccent(accentColor);
      if (!check.passes) {
        throw invalid('accentColor', 'low_contrast', { suggestion: check.suggestion });
      }
    }
    if (subdomain) {
      const problem = this.refusal(subdomain);
      if (problem) throw invalid('subdomain', problem);
    }
    try {
      const studio = await this.db.studio.update({
        where: { id: studioId },
        data: { accentColor, subdomain },
      });
      await this.record(studioId, user, 'studio.brand_updated', Object.keys(input));
      return this.describe(studio);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError('subdomain_taken');
      }
      throw error;
    }
  }

  async availability(studioId: string, value: string): Promise<SubdomainAvailabilityDto> {
    const subdomain = value.trim().toLowerCase();
    const problem = this.refusal(subdomain);
    if (problem) return { available: false, reason: problem };
    const holder = await this.db.studio.findUnique({
      where: { subdomain },
      select: { id: true },
    });
    return holder && holder.id !== studioId
      ? { available: false, reason: 'subdomain_taken' }
      : { available: true, reason: null };
  }

  /** Why nobody may have this address. */
  private refusal(subdomain: string) {
    const { name, domain } = this.config.brand;
    // "localhost" and other one-label domains are not a name to imitate.
    const label = domain.includes('.') ? domain.split('.')[0]! : '';
    return subdomainProblem(subdomain, [name, label]);
  }

  async setLogo(studioId: string, user: User, bytes: Buffer): Promise<StudioBrandDto> {
    await this.plans.assertStudioFeature(studioId, 'studioBranding');
    const logo = await heavyWork(() => encodeLogo(bytes));
    const storageKey = `studios/${studioId}/logo/${randomUUID()}.png`;
    const file = await this.db.storedFile.create({
      data: {
        studioId,
        purpose: 'studio_logo',
        storageKey,
        mimeType: 'image/png',
        sizeBytes: logo.data.length,
        width: logo.width,
        height: logo.height,
        ownerUserId: user.id,
        ...pendingUpload(),
      },
    });
    await upload(this.db, this.storage, this.logger, file, () =>
      this.storage.put(storageKey, logo.data, 'image/png'),
    );
    let studio: Studio;
    try {
      studio = await this.replaceLogo(studioId, file.id);
    } catch (error) {
      await abandonUpload(this.db, this.storage, this.logger, file, true);
      throw error;
    }
    await this.record(studioId, user, 'studio.logo_uploaded');
    return this.describe(studio);
  }

  async removeLogo(studioId: string, user: User): Promise<StudioBrandDto> {
    const studio = await this.replaceLogo(studioId, null);
    await this.record(studioId, user, 'studio.logo_removed');
    return this.describe(studio);
  }

  private async replaceLogo(studioId: string, fileId: string | null): Promise<Studio> {
    const { studio, old } = await this.db.$transaction(async (tx) => {
      // Parallel uploads take turns, so that none leaves an orphan behind.
      await tx.$queryRaw`SELECT 1 FROM "Studio" WHERE "id" = ${studioId} FOR UPDATE`;
      const old = await tx.storedFile.findMany({
        where: { studioId, purpose: 'studio_logo', expiresAt: null },
      });
      if (fileId && !(await activateUpload(tx, fileId, null))) throw new AppError('unavailable');
      const studio = await tx.studio.update({
        where: { id: studioId },
        data: { logoFileId: fileId },
      });
      await tx.storedFile.updateMany({
        where: { id: { in: old.map((f) => f.id) } },
        data: { expiresAt: new Date() },
      });
      return { studio, old };
    });
    await briefly(
      Promise.all(old.map((file) => abandonUpload(this.db, this.storage, this.logger, file, true))),
    );
    return studio;
  }

  async logo(fileId: string): Promise<Buffer> {
    const file = await this.db.storedFile.findFirst({
      where: { id: fileId, purpose: 'studio_logo', deletedAt: null, expiresAt: null },
      select: { storageKey: true },
    });
    if (!file) throw new AppError('not_found');
    return this.storage.get(file.storageKey);
  }

  /** For the login page of a subdomain; an unknown one simply looks neutral. */
  async bySubdomain(subdomain: string): Promise<BrandDto> {
    const studio = await this.db.studio.findUnique({
      where: { subdomain: subdomain.toLowerCase() },
    });
    return studio ? studioBrand(this.context, studio) : neutralBrand(this.config);
  }

  private record(studioId: string, user: User, action: string, fields?: string[]) {
    return this.activity.record({
      studioId,
      actor: { type: 'user', userId: user.id, label: user.name },
      action,
      entityType: 'studio',
      entityId: studioId,
      meta: fields && { fields },
    });
  }
}
