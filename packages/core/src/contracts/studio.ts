/** Request and response contracts of the studio area: profile, dashboard, brand, new weddings. */
import { z } from 'zod';
import { HEX_COLOR } from '../brand/color.js';
import { isArchived, isLocalDate } from '../time.js';
import {
  emailSchema,
  httpsUrlSchema,
  idSchema,
  localDateSchema,
  localeSchema,
  nameSchema,
  phoneSchema,
  textSchema,
} from './common.js';

export const createStudioSchema = z.object({
  name: nameSchema,
  isVenue: z.boolean().default(false),
});
export const studioParamsSchema = z.object({ studioId: idSchema });

export type CreateStudioInput = z.input<typeof createStudioSchema>;

export const updateStudioSchema = z
  .strictObject({
    name: nameSchema,
    isVenue: z.boolean(),
    locale: localeSchema,
    contactEmail: emailSchema.nullable(),
    contactPhone: phoneSchema.nullable(),
    website: httpsUrlSchema.nullable(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'empty_update' });
export type UpdateStudioInput = z.input<typeof updateStudioSchema>;

export interface StudioDto {
  id: string;
  name: string;
  isVenue: boolean;
  subdomain: string | null;
  role: 'owner' | 'member';
  subscriptionActive: boolean;
  /** The caller is a member above the team size of the current plan. */
  readOnly: boolean;
  locale: z.infer<typeof localeSchema>;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  /** null without an active subscription. */
  plan: {
    key: 'studio_start' | 'studio_pro' | 'studio_brand';
    maxActiveWeddings: number | null;
    teamSize: number | null;
    hallTemplates: boolean;
    studioBranding: boolean;
    hidePoweredBy: boolean;
  } | null;
  usage: {
    /** Places taken in the plan: linked active weddings and graceWeddings. */
    activeWeddings: number;
    /** Unlinked weddings whose couple still has the Full plan the studio provided. */
    graceWeddings: number;
    members: number;
  };
}

// --- Brand ----------------------------------------------------------------------

/** What a wedding or a login page shows: the studio's brand or the neutral product one. */
export const brandSchema = z.strictObject({
  source: z.enum(['studio', 'neutral']),
  name: z.string(),
  logoUrl: z.string().nullable(),
  /** Replaces --color-accent; null keeps the default. */
  accentColor: z.string().nullable(),
  website: z.string().nullable(),
  /** Show the "powered by" credit. */
  poweredBy: z.boolean(),
});
export type BrandDto = z.infer<typeof brandSchema>;

export const accentColorSchema = z.string().trim().toLowerCase().regex(HEX_COLOR, 'invalid_color');

export const updateBrandSchema = z
  .strictObject({
    accentColor: accentColorSchema.nullable(),
    subdomain: z.string().trim().toLowerCase().max(64).nullable(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'empty_update' });
export type UpdateBrandInput = z.input<typeof updateBrandSchema>;

export interface StudioBrandDto {
  accentColor: string | null;
  logoUrl: string | null;
  subdomain: string | null;
  /** Whether the current plan includes branding; without it guests see the neutral brand. */
  available: boolean;
  /** Domain the subdomain is appended to. */
  domain: string;
  effective: BrandDto;
}

export const subdomainParamsSchema = z.object({ subdomain: textSchema(64, 1) });
export interface SubdomainAvailabilityDto {
  /** Free, or already this studio's own. */
  available: boolean;
  reason: 'subdomain_taken' | 'subdomain_format' | 'subdomain_reserved' | null;
}
export const logoParamsSchema = z.object({ fileId: idSchema });
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;

// --- Dashboard ------------------------------------------------------------------

export const WEDDING_STATUSES = ['active', 'archived', 'read_only'] as const;
export type StudioWeddingStatus = (typeof WEDDING_STATUSES)[number];

export const ATTENTION_REASONS = ['deadline_near', 'many_unanswered'] as const;
export type AttentionReason = (typeof ATTENTION_REASONS)[number];

export const DASHBOARD_SORTS = [
  'date',
  'name',
  'answered',
  'unseated',
  'not_sent',
  'created',
] as const;

const flag = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => value === 'true');

const dashboardFilter = {
  q: textSchema(80).optional(),
  /** "current" is everything that is not archived. */
  status: z.enum(['current', 'all', ...WEDDING_STATUSES]).default('current'),
  attention: flag,
  sort: z.enum(DASHBOARD_SORTS).default('date'),
  dir: z.enum(['asc', 'desc']).default('asc'),
};

export const dashboardQuerySchema = z.strictObject({
  ...dashboardFilter,
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type DashboardQuery = z.input<typeof dashboardQuerySchema>;

/** The same filters as the list, or the ticked rows. */
export const exportQuerySchema = z.strictObject({
  ...dashboardFilter,
  /** Comma separated wedding ids; when present the status filter defaults to everything. */
  ids: z
    .string()
    .max(12_000)
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(idSchema).max(300))
    .optional(),
});

export interface StudioWeddingRow {
  id: string;
  publicId: string;
  partner1Name: string;
  partner2Name: string;
  date: string;
  city: string;
  /** Days from today in the wedding timezone; negative once the day has passed. */
  daysLeft: number;
  status: StudioWeddingStatus;
  /** Put away by hand, so it can be brought back; false once its date has archived it anyway. */
  archivedByStudio: boolean;
  /** Read-only because a downgrade left it above the plan limit (linked last, locked first). */
  overPlanLimit: boolean;
  hasCouple: boolean;
  coupleInvitePending: boolean;
  rsvpDeadline: string | null;
  households: number;
  respondedHouseholds: number;
  /** null while there is nobody to answer. */
  answeredPercent: number | null;
  guests: number;
  /** Seats still to assign: attending guests of events with seating. */
  unseated: number;
  notSent: number;
  attention: AttentionReason[];
}

export interface StudioDashboardDto {
  items: StudioWeddingRow[];
  /** Rows matching the filters, over all pages. */
  total: number;
  page: number;
  pageSize: number;
  /** Over all weddings of the studio, whatever the filters. */
  counts: Record<'all' | StudioWeddingStatus, number>;
  /** Most urgent first, at most 20, whatever the filters. */
  attention: StudioWeddingRow[];
}

/**
 * Filing in the studio's own list, one wedding or many. It frees no place in the plan (a wedding
 * is active by its date) and changes nobody's access.
 */
export const archiveWeddingsSchema = z.strictObject({
  ids: z.array(idSchema).min(1).max(300),
  archived: z.boolean(),
});
export interface ArchiveWeddingsDto {
  /** Those whose state actually changed. */
  changed: number;
}

// --- New weddings -----------------------------------------------------------------

/** Read beside createWeddingSchema from the same body. */
export const studioWeddingExtrasSchema = z.object({ hallTemplateId: idSchema.optional() });

export const studioWeddingParamsSchema = z.object({ studioId: idSchema, weddingId: idSchema });

/** A new wedding with the settings, events, menus, hall plans and design of an existing one. */
export const duplicateWeddingSchema = z.strictObject({
  partner1Name: nameSchema,
  partner2Name: nameSchema,
  date: localDateSchema.refine(
    // The exact check needs the timezone of the source and happens on the server.
    (date) => !isLocalDate(date) || !isArchived(date, 'UTC', new Date()),
    'date_archived',
  ),
});
export type DuplicateWeddingInput = z.input<typeof duplicateWeddingSchema>;
