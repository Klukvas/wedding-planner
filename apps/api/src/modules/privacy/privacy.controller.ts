import { Controller, Delete, Get, HttpCode, Post, StreamableFile } from '@nestjs/common';
import { confirmedDayContactsSchema } from '@wp/core/contracts/guests';
import {
  eraseGuestSchema,
  guestDataParamsSchema,
  requestDeletionSchema,
  type AccountPrivacyDto,
  type DeletionStateDto,
  type WeddingPrivacyDto,
} from '@wp/core/contracts/privacy';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import { AppError } from '@wp/core/errors';
import { verifyPassword } from '@wp/core/password';
import type { User } from '@wp/db';
import type { z } from 'zod';
import {
  Authenticated,
  CurrentSession,
  CurrentWedding,
  WeddingAccess,
} from '../../access/decorators.js';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { DeletionService } from './deletion.service.js';
import { PrivacyService, type Download } from './privacy.service.js';

const confirmedEraseSchema = eraseGuestSchema.extend({
  confirmedDayContacts: confirmedDayContactsSchema.optional(),
});

const file = ({ stream, name, type }: Download) =>
  new StreamableFile(stream, { type, disposition: `attachment; filename="${name}"` });

@Controller()
export class PrivacyController {
  constructor(
    private readonly privacy: PrivacyService,
    private readonly deletions: DeletionService,
    private readonly limiter: RateLimiter,
  ) {}

  private async confirm(user: User, password: string): Promise<void> {
    const attempt = await this.limiter.attempt([
      { key: `privacy:password:${user.id}`, windowSeconds: 900, maxFailures: 10 },
    ]);
    if (!(await verifyPassword(password, user.passwordHash))) {
      // Not invalid_credentials: that answers 401, which a client may read as a lost session.
      throw new AppError('validation_failed', 'Request validation failed', [
        { path: 'password', message: 'wrong_password' },
      ]);
    }
    await attempt.succeed();
  }

  private limitExports(userId: string) {
    return this.limiter.attempt([
      { key: `export:${userId}`, windowSeconds: 3600, maxAttempts: 30 },
    ]);
  }

  @WeddingAccess('settings', 'read')
  @Get('weddings/:weddingId/privacy')
  wedding(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
  ): Promise<WeddingPrivacyDto> {
    return this.privacy.wedding(context.wedding);
  }

  @WeddingAccess('settings', 'delete')
  @Post('weddings/:weddingId/privacy/deletion')
  async deleteWedding(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() { wedding }: WeddingContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(requestDeletionSchema) body: z.output<typeof requestDeletionSchema>,
  ): Promise<DeletionStateDto> {
    await this.confirm(user, body.password);
    return this.deletions.requestWedding(wedding.id, user);
  }

  @WeddingAccess('settings', 'delete')
  @Delete('weddings/:weddingId/privacy/deletion')
  @HttpCode(204)
  async keepWedding(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() { wedding }: WeddingContext,
    @CurrentSession() { user }: SessionContext,
  ): Promise<void> {
    await this.deletions.cancelWedding(wedding.id, user);
  }

  /** Everything the wedding holds: JSON, CSV and files in one archive, never stored. */
  @WeddingAccess('settings', 'read')
  @Get('weddings/:weddingId/privacy/export')
  async exportWedding(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<StreamableFile> {
    await this.limitExports(session.user.id);
    return file(await this.privacy.weddingExport(context, session));
  }

  /** A guest asks the couple what is held about them, consent record included. */
  @WeddingAccess('dietary', 'read')
  @Get('weddings/:weddingId/privacy/guests/:guestId/export')
  async exportGuest(
    @ZodParams(guestDataParamsSchema) { guestId }: z.output<typeof guestDataParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<StreamableFile> {
    await this.limitExports(session.user.id);
    return file(await this.privacy.guestExport(context, session, guestId));
  }

  @WeddingAccess('settings', 'delete')
  @Post('weddings/:weddingId/privacy/guests/:guestId/erase')
  @HttpCode(204)
  async eraseGuest(
    @ZodParams(guestDataParamsSchema) { guestId }: z.output<typeof guestDataParamsSchema>,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() { user }: SessionContext,
    @ZodBody(confirmedEraseSchema) body: z.output<typeof confirmedEraseSchema>,
  ): Promise<void> {
    await this.privacy.eraseGuest(context, guestId, user, body.confirmedDayContacts);
  }

  @Authenticated()
  @Get('privacy/account')
  account(@CurrentSession() { user }: SessionContext): Promise<AccountPrivacyDto> {
    return this.deletions.account(user.id);
  }

  @Authenticated()
  @Post('privacy/account/deletion')
  async deleteAccount(
    @CurrentSession() { user }: SessionContext,
    @ZodBody(requestDeletionSchema) body: z.output<typeof requestDeletionSchema>,
  ): Promise<DeletionStateDto> {
    await this.confirm(user, body.password);
    return this.deletions.requestAccount(user);
  }

  @Authenticated()
  @Delete('privacy/account/deletion')
  @HttpCode(204)
  async keepAccount(@CurrentSession() { user }: SessionContext): Promise<void> {
    await this.deletions.cancelAccount(user.id);
  }

  @Authenticated()
  @Get('privacy/account/export')
  async exportAccount(@CurrentSession() { user }: SessionContext): Promise<StreamableFile> {
    await this.limitExports(user.id);
    return file(await this.privacy.accountExport(user.id));
  }
}
