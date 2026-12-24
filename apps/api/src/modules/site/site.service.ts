import { Inject, Injectable } from '@nestjs/common';
import { LOCALES } from '@wp/config/locales';
import {
  CORE_TEMPLATES,
  TEMPLATE_KEYS,
  type Focus,
  type GuestSiteDto,
  SECTION_KEYS,
  type InvitationTexts,
  type SectionKey,
  type SiteContent,
  type SiteEditorDto,
  type SiteMediaDto,
  type siteUpdateSchema,
  type TextField,
} from '@wp/core/contracts/site';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import { GALLERY_LIMIT } from '@wp/core/site/media';
import { siteBrand } from '@wp/core/site/brand';
import { normalizeSections } from '@wp/core/site/sections';
import { fromDbDate } from '@wp/core/time';
import { Prisma, type Db, type DbClient, type StoredFile, type Wedding } from '@wp/db';
import type { z } from 'zod';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { lockWedding, transact } from '../../infra/transaction.js';
import { eventFields } from '../events/event-data.js';
import { userActor } from '../guests/actor.js';
import { PICTURE_PURPOSES, SiteMedia } from './media.service.js';
import { readSite, type StoredSite } from './stored.js';
import { weddingBrand } from '../studios/brand.js';

type Update = z.output<typeof siteUpdateSchema>;

export interface SiteCaller {
  context: WeddingContext;
  session: SessionContext;
}

export const cabinetMediaBase = (weddingId: string) => `/api/v1/weddings/${weddingId}/site/media`;
export const guestMediaBase = (publicId: string) => `/api/v1/guest/${publicId}/media`;

const pictureIds = (site: StoredSite) => [
  ...Object.values(site.slots),
  ...site.gallery.map((picture) => picture.id),
];

/** Only these texts belong to the invitation itself; the rest appears once the site is published. */
const INVITATION_FIELDS: readonly TextField[] = [
  'intro',
  'greeting',
  'lead',
  'contactLine',
  'shareText',
];
const PREVIEW_FIELDS: readonly TextField[] = ['intro', 'shareText'];

function pickTexts(content: SiteContent, fields: readonly TextField[]): SiteContent {
  const out: SiteContent = {};
  for (const locale of LOCALES) {
    const texts = content[locale];
    if (!texts) continue;
    out[locale] = Object.fromEntries(
      fields.filter((field) => texts[field]).map((field) => [field, texts[field]]),
    ) as InvitationTexts;
  }
  return out;
}

/** The texts that belong to a section rather than to the invitation. */
const SECTION_TEXTS = {
  story: ['storyTitle', 'story'],
  dresscode: ['dressNote'],
  travel: ['transfer', 'lodging'],
  faq: ['faq'],
  gallery: [],
  album: [],
  gift: ['giftNote'],
} satisfies Record<SectionKey, readonly (keyof InvitationTexts)[]>;

/**
 * The site as guests may see it: nothing of a section that is switched off, and before
 * publication only the invitation itself.
 */
function guestSite(site: StoredSite): StoredSite {
  const published = site.publishedAt !== null;
  const on = new Set(published ? site.sections.filter((s) => s.enabled).map((s) => s.key) : []);
  const off = SECTION_KEYS.filter((key) => !on.has(key)).flatMap((key) => SECTION_TEXTS[key]);
  const texts = published ? site.texts : pickTexts(site.texts, INVITATION_FIELDS);
  const slots = { ...site.slots };
  if (!on.has('story')) delete slots.story;
  return {
    ...site,
    texts: Object.fromEntries(
      Object.entries(texts).map(([locale, fields]) => [
        locale,
        Object.fromEntries(
          Object.entries(fields).filter(([field]) => !(off as string[]).includes(field)),
        ),
      ]),
    ),
    slots,
    sections: published ? site.sections : [],
    dressColors: on.has('dresscode') ? site.dressColors : [],
    gallery: on.has('gallery') ? site.gallery : [],
    gift: on.has('gift') ? site.gift : null,
    photoAlbumUrl: on.has('album') ? site.photoAlbumUrl : null,
  };
}

/** Empty strings and empty questions are the same as nothing. */
function tidy(content: SiteContent): SiteContent {
  const out: SiteContent = {};
  for (const locale of LOCALES) {
    const texts = content[locale];
    if (!texts) continue;
    const { faq, ...fields } = texts;
    const filled = Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value),
    ) as InvitationTexts;
    const questions = faq?.filter((item) => item.question || item.answer);
    if (questions?.length) filled.faq = questions;
    if (Object.keys(filled).length) out[locale] = filled;
  }
  return out;
}

@Injectable()
export class SiteService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
    private readonly media: SiteMedia,
  ) {}

  private async load(weddingId: string, client: DbClient = this.db): Promise<StoredSite> {
    return readSite(await client.weddingSite.findUnique({ where: { weddingId } }));
  }

  private async files(
    weddingId: string,
    ids: readonly string[],
    client: DbClient = this.db,
    { retired = false } = {},
  ) {
    if (ids.length === 0) return new Map<string, StoredFile>();
    const rows = await client.storedFile.findMany({
      where: {
        weddingId,
        id: { in: [...ids] },
        purpose: { in: PICTURE_PURPOSES },
        expiresAt: null,
        ...(retired ? null : { deletedAt: null }),
      },
    });
    return new Map(rows.map((row) => [row.id, row]));
  }

  private async mediaDto(
    weddingId: string,
    site: StoredSite,
    base: string,
    withGallery: boolean,
  ): Promise<SiteMediaDto> {
    const files = await this.files(weddingId, pictureIds(site));
    const slots: SiteMediaDto['slots'] = {};
    for (const [slot, id] of Object.entries(site.slots)) {
      const file = files.get(id);
      if (file) slots[slot as keyof SiteMediaDto['slots']] = this.media.describe(file, base);
    }
    const gallery = withGallery
      ? site.gallery.flatMap(({ id, alt }) => {
          const file = files.get(id);
          return file ? [this.media.describe(file, base, alt)] : [];
        })
      : [];
    return { slots, gallery };
  }

  private async watermark(weddingId: string): Promise<boolean> {
    return (await this.plans.forWedding(weddingId)).features.watermark;
  }

  /** What a household sees next to the card; the sections wait for publication. */
  async forGuest(weddingId: string, publicId: string): Promise<GuestSiteDto> {
    const site = guestSite(await this.load(weddingId));
    return {
      templateKey: site.templateKey,
      tokens: site.tokens,
      content: site.texts,
      published: site.publishedAt !== null,
      sections: site.sections,
      dressColors: site.dressColors,
      media: await this.mediaDto(weddingId, site, guestMediaBase(publicId), true),
      photoAlbumUrl: site.photoAlbumUrl,
      gift: site.gift,
      envelope: site.envelopeEnabled,
      watermark: await this.watermark(weddingId),
    };
  }

  /** For visitors without a personal link: the card's look and words, no pictures, no details. */
  async forPublic(weddingId: string): Promise<GuestSiteDto> {
    const site = await this.load(weddingId);
    return {
      templateKey: site.templateKey,
      tokens: site.tokens,
      content: pickTexts(site.texts, PREVIEW_FIELDS),
      published: false,
      sections: [],
      dressColors: [],
      media: { slots: {}, gallery: [] },
      photoAlbumUrl: null,
      gift: null,
      envelope: site.envelopeEnabled,
      watermark: await this.watermark(weddingId),
    };
  }

  async editor({ context }: SiteCaller): Promise<SiteEditorDto> {
    const { wedding } = context;
    const site = await this.load(wedding.id);
    const events = await this.db.event.findMany({
      where: { weddingId: wedding.id },
      orderBy: [{ sortOrder: 'asc' }, { date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    });
    return {
      version: site.version,
      templateKey: site.templateKey,
      tokens: site.tokens,
      content: site.texts,
      sections: site.sections,
      dressColors: site.dressColors,
      gift: site.gift,
      photoAlbumUrl: site.photoAlbumUrl,
      envelopeEnabled: site.envelopeEnabled,
      publishedAt: site.publishedAt?.toISOString() ?? null,
      media: await this.mediaDto(wedding.id, site, cabinetMediaBase(wedding.id), true),
      watermark: await this.watermark(wedding.id),
      brand: await this.studioBrand(wedding.id),
      wedding: {
        publicId: wedding.publicId,
        partner1Name: wedding.partner1Name,
        partner2Name: wedding.partner2Name,
        date: fromDbDate(wedding.date),
        city: wedding.city,
        timezone: wedding.timezone,
        locales: wedding.locales,
        defaultLocale: wedding.defaultLocale,
        deadline: wedding.rsvpDeadline && fromDbDate(wedding.rsvpDeadline),
      },
      events: events.map(eventFields),
      sampleGuests: await this.sampleGuests(context),
      templates: [...this.templates()],
    };
  }

  /** For the preview: what guests will see at the foot of the page, when a studio signs it. */
  private async studioBrand(weddingId: string): Promise<SiteEditorDto['brand']> {
    const brand = await weddingBrand(
      { db: this.db, plans: this.plans, config: this.config },
      weddingId,
    );
    return siteBrand(brand) ?? undefined;
  }

  private templates() {
    return this.config.features.allTemplates ? TEMPLATE_KEYS : CORE_TEMPLATES;
  }

  private async sampleGuests({ wedding, facts }: WeddingContext): Promise<string[]> {
    if (!can(facts, 'guests', 'read')) return [];
    const household = await this.db.household.findFirst({
      where: { weddingId: wedding.id, deletedAt: null, guests: { some: { deletedAt: null } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        guests: { where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }] },
      },
    });
    return household?.guests.map((guest) => guest.firstName).slice(0, 6) ?? [];
  }

  async update(caller: SiteCaller, input: Update): Promise<SiteEditorDto> {
    const { wedding } = caller.context;
    if (input.templateKey && !this.templates().includes(input.templateKey)) {
      throw new AppError('validation_failed', 'Request validation failed', [
        { path: 'templateKey', message: 'unavailable_template' },
      ]);
    }
    if (input.gallery && input.gallery.length > GALLERY_LIMIT) {
      throw new AppError('limit_reached', 'Too many pictures', { limit: GALLERY_LIMIT });
    }
    const dropped = await this.write(wedding, input.version, async (tx, site) => {
      const slots = { ...site.slots };
      for (const [slot, id] of Object.entries(input.slots ?? {})) {
        const key = slot as keyof typeof slots;
        if (id) slots[key] = id;
        else delete slots[key];
      }
      const next: StoredSite = {
        ...site,
        templateKey: input.templateKey ?? site.templateKey,
        tokens: input.tokens ?? site.tokens,
        texts: input.content ? tidy(input.content) : site.texts,
        sections: input.sections ? normalizeSections(input.sections) : site.sections,
        dressColors: input.dressColors ?? site.dressColors,
        gift: input.gift === undefined ? site.gift : input.gift,
        photoAlbumUrl: input.photoAlbumUrl === undefined ? site.photoAlbumUrl : input.photoAlbumUrl,
        envelopeEnabled: input.envelopeEnabled ?? site.envelopeEnabled,
        slots,
        gallery: input.gallery ?? site.gallery,
      };
      const referenced = [
        ...Object.values(input.slots ?? {}).filter((id): id is string => Boolean(id)),
        ...(input.gallery?.map((picture) => picture.id) ?? []),
      ];
      const known = await this.files(wedding.id, referenced, tx);
      if (referenced.some((id) => !known.has(id))) throw new AppError('not_found');
      if (input.focus) await this.aim(tx, wedding.id, next, input.focus);
      return next;
    });
    await this.discard(wedding.id, dropped);
    await this.activity.record({
      weddingId: wedding.id,
      actor: userActor(caller.session),
      action: 'site.updated',
      entityType: 'site',
      meta: { fields: Object.keys(input).filter((key) => key !== 'version') },
    });
    return this.editor(caller);
  }

  /** Stores the chosen points, only for photographs this wedding's site shows. */
  private async aim(
    tx: Prisma.TransactionClient,
    weddingId: string,
    site: StoredSite,
    points: Record<string, Focus>,
  ): Promise<void> {
    const shown = new Set(pictureIds(site));
    const files = await this.files(weddingId, Object.keys(points), tx);
    for (const [id, { x, y }] of Object.entries(points)) {
      if (!shown.has(id) || !files.has(id)) throw new AppError('not_found');
      await tx.storedFile.update({ where: { id }, data: { focalX: x, focalY: y } });
    }
  }

  /**
   * One serialized change of the site row. `version` undefined means the change applies to
   * whatever is current (an upload adds to it). Returns ids of pictures no longer shown.
   */
  private async write(
    wedding: Wedding,
    version: number | undefined,
    change: (tx: Prisma.TransactionClient, site: StoredSite) => Promise<StoredSite>,
  ): Promise<string[]> {
    return transact(this.db, async (tx) => {
      await lockWedding(tx, wedding.id);
      const current = await this.load(wedding.id, tx);
      if (version !== undefined && version !== current.version) {
        throw new AppError('stale_version');
      }
      const next = await change(tx, current);
      const data = {
        templateKey: next.templateKey,
        tokens: next.tokens as Prisma.InputJsonValue,
        content: {
          texts: next.texts,
          sections: next.sections,
          dressColors: next.dressColors,
        } as Prisma.InputJsonValue,
        media: { slots: next.slots, gallery: next.gallery } as Prisma.InputJsonValue,
        gift: next.gift ? (next.gift as Prisma.InputJsonValue) : Prisma.DbNull,
        photoAlbumUrl: next.photoAlbumUrl,
        envelopeEnabled: next.envelopeEnabled,
        publishedAt: next.publishedAt,
        version: current.version + 1,
      };
      await tx.weddingSite.upsert({
        where: { weddingId: wedding.id },
        create: { weddingId: wedding.id, ...data },
        update: data,
      });
      const kept = new Set(pictureIds(next));
      return pictureIds(current).filter((id) => !kept.has(id));
    });
  }

  /** Uploaded photos that are no longer shown are retired; generated ones stay in the history. */
  private async discard(weddingId: string, ids: readonly string[]): Promise<void> {
    const files = await this.files(weddingId, ids);
    for (const file of files.values()) {
      if (file.purpose === 'site_photo') await this.media.retire(file);
    }
  }

  async publish(caller: SiteCaller, published: boolean): Promise<SiteEditorDto> {
    const { wedding } = caller.context;
    await this.write(wedding, undefined, async (_tx, site) => ({
      ...site,
      publishedAt: published ? (site.publishedAt ?? new Date()) : null,
    }));
    await this.activity.record({
      weddingId: wedding.id,
      actor: userActor(caller.session),
      action: published ? 'site.published' : 'site.unpublished',
      entityType: 'site',
    });
    return this.editor(caller);
  }

  async upload(
    caller: SiteCaller,
    target: 'gallery' | keyof StoredSite['slots'],
    file: { buffer: Buffer; originalname?: string },
  ): Promise<SiteEditorDto> {
    const { wedding } = caller.context;
    if (target === 'gallery') {
      const site = await this.load(wedding.id);
      if (site.gallery.length >= GALLERY_LIMIT) {
        throw new AppError('limit_reached', 'Too many pictures', { limit: GALLERY_LIMIT });
      }
    }
    const stored = await this.media.store(wedding.id, 'site_photo', file.buffer, {
      userId: caller.session.user.id,
      name: file.originalname,
    });
    let dropped: string[];
    try {
      dropped = await this.write(wedding, undefined, async (_tx, site) => {
        if (target !== 'gallery') {
          return { ...site, slots: { ...site.slots, [target]: stored.id } };
        }
        if (site.gallery.length >= GALLERY_LIMIT) {
          throw new AppError('limit_reached', 'Too many pictures', { limit: GALLERY_LIMIT });
        }
        return { ...site, gallery: [...site.gallery, { id: stored.id, alt: '' }] };
      });
    } catch (error) {
      // The reply to the commit may be all that was lost: a picture the page shows stays. The
      // lock waits for a commit still under way.
      const shown = await transact(this.db, async (tx) => {
        await lockWedding(tx, wedding.id);
        return pictureIds(await this.load(wedding.id, tx)).includes(stored.id);
      });
      if (!shown) await this.media.remove(stored);
      throw error;
    }
    await this.discard(wedding.id, dropped);
    return this.editor(caller);
  }

  /**
   * Belongs to the picture rather than to the site row, so choosing it never clashes with a
   * partner's autosave.
   */
  /** The couple still reach a photo they removed until it is purged; guests never do. */
  async cabinetPicture(weddingId: string, fileId: string, name: string) {
    const found = await this.files(weddingId, [fileId], this.db, { retired: true });
    const file = found.get(fileId);
    if (!file) throw new AppError('not_found');
    return this.media.read(file, name);
  }

  /** Guests reach only pictures the page shows them. */
  async guestPicture(weddingId: string, fileId: string, name: string) {
    const file = pictureIds(guestSite(await this.load(weddingId))).includes(fileId)
      ? (await this.files(weddingId, [fileId])).get(fileId)
      : undefined;
    if (!file) throw new AppError('not_found');
    return this.media.read(file, name);
  }
}
