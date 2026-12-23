import { Controller, Get, HttpCode, Inject, Post, Put, Req } from '@nestjs/common';
import type { PersonalLinkDto, PublicWeddingDto, GuestViewDto } from '@wp/core/contracts/rsvp';
import {
  guestParamsPublicSchema,
  openedSchema,
  removePlusOneSchema,
  submitRsvpSchema,
  withdrawDietarySchema,
} from '@wp/core/contracts/rsvp';
import { AppError } from '@wp/core/errors';
import { fromDbDate } from '@wp/core/time';
import type { Db } from '@wp/db';
import type { Request } from 'express';
import type { z } from 'zod';
import { CurrentGuest, GuestAccess, Public } from '../../access/decorators.js';
import type { GuestContext } from '../../access/types.js';
import { clientIp } from '../../common/client-ip.js';
import { ZodBody, ZodParams } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { Plans } from '../../infra/plans.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { InvitesService } from '../invites/invites.service.js';
import { SiteService } from '../site/site.service.js';
import { weddingBrand } from '../studios/brand.js';
import { RsvpService } from './rsvp.service.js';

const HOUR = 3600;

/** What a household does with its personal link. The session cookie decides who it is. */
@Controller('guest/:publicId')
export class GuestController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rsvp: RsvpService,
    private readonly invites: InvitesService,
    private readonly limiter: RateLimiter,
    private readonly site: SiteService,
  ) {}

  private async withSite(guest: GuestContext, view: GuestViewDto): Promise<GuestViewDto> {
    return { ...view, site: await this.site.forGuest(guest.weddingId, guest.weddingPublicId) };
  }

  private async throttle(guest: GuestContext): Promise<void> {
    await this.limiter.attempt([
      { key: `rsvp:${guest.householdId}`, windowSeconds: HOUR, maxAttempts: 60 },
    ]);
  }

  @GuestAccess()
  @Get()
  async view(@CurrentGuest() guest: GuestContext): Promise<GuestViewDto> {
    return this.withSite(guest, await this.rsvp.view(guest));
  }

  @GuestAccess()
  @Post('opened')
  @HttpCode(204)
  async opened(
    @CurrentGuest() guest: GuestContext,
    @ZodBody(openedSchema) body: z.output<typeof openedSchema>,
  ): Promise<void> {
    await this.rsvp.opened(guest, body.householdPublicId);
  }

  @GuestAccess()
  @Put('rsvp')
  async submit(
    @CurrentGuest() guest: GuestContext,
    @ZodBody(submitRsvpSchema) body: z.output<typeof submitRsvpSchema>,
  ): Promise<GuestViewDto> {
    await this.throttle(guest);
    return this.withSite(guest, await this.rsvp.submit(guest, body));
  }

  @GuestAccess()
  @Post('dietary/withdraw')
  @HttpCode(200)
  async withdraw(
    @CurrentGuest() guest: GuestContext,
    @ZodBody(withdrawDietarySchema) body: z.output<typeof withdrawDietarySchema>,
  ): Promise<GuestViewDto> {
    await this.throttle(guest);
    return this.withSite(guest, await this.rsvp.withdraw(guest, body));
  }

  @GuestAccess()
  @Post('plus-ones/remove')
  @HttpCode(200)
  async removePlusOne(
    @CurrentGuest() guest: GuestContext,
    @ZodBody(removePlusOneSchema) body: z.output<typeof removePlusOneSchema>,
  ): Promise<GuestViewDto> {
    await this.throttle(guest);
    return this.withSite(guest, await this.rsvp.removePlusOne(guest, body));
  }

  /** The way back when the page was opened inside a messenger's browser (D15). */
  @GuestAccess()
  @Get('personal-link')
  async personalLink(@CurrentGuest() guest: GuestContext): Promise<PersonalLinkDto> {
    const token = await this.db.inviteToken.findUniqueOrThrow({
      where: { id: guest.inviteTokenId },
    });
    const url = this.invites.linkFor(token);
    if (!url) throw new AppError('unavailable');
    return { url };
  }
}

@Controller('public/weddings')
export class PublicWeddingController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly limiter: RateLimiter,
    private readonly site: SiteService,
    private readonly plans: Plans,
  ) {}

  @Public()
  @Get(':publicId')
  async get(
    @ZodParams(guestParamsPublicSchema) params: z.output<typeof guestParamsPublicSchema>,
    @Req() request: Request,
  ): Promise<PublicWeddingDto> {
    const ip = clientIp(request, this.config.internalApiSecret);
    await this.limiter.attempt([
      { key: `public-wedding:${ip}`, windowSeconds: 900, maxAttempts: 1200 },
    ]);
    const wedding = await this.db.wedding.findUnique({ where: { publicId: params.publicId } });
    if (!wedding) throw new AppError('not_found');
    return {
      partner1Name: wedding.partner1Name,
      partner2Name: wedding.partner2Name,
      date: fromDbDate(wedding.date),
      locales: wedding.locales,
      defaultLocale: wedding.defaultLocale,
      site: await this.site.forPublic(wedding.id),
      brand: await weddingBrand(
        { db: this.db, plans: this.plans, config: this.config },
        wedding.id,
      ),
    };
  }
}
