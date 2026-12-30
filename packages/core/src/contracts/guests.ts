import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import { IMPORT_FIELDS } from '../guests/import-table.js';
import { IMPORT_ISSUE_CODES, MAX_PLUS_ONES } from '../guests/import-types.js';
import {
  cleanText,
  emailSchema,
  idSchema,
  localeSchema,
  nameSchema,
  textSchema,
  versionSchema,
} from './common.js';
import { confirmQuerySchema } from './events.js';

export const AGE_GROUPS = ['adult', 'infant', 'child', 'teen'] as const;
export const GUEST_SIDES = ['partner1', 'partner2', 'both'] as const;
export const RSVP_STATUSES = ['pending', 'attending', 'declined'] as const;
export const LINK_STATUSES = ['none', 'active', 'revoked'] as const;

export const ageGroupSchema = z.enum(AGE_GROUPS);
export const rsvpStatusSchema = z.enum(RSVP_STATUSES);
export const dietaryTextSchema = textSchema(500, 1);

const tagSchema = textSchema(40, 1);
const lastName = textSchema(80);

export const guestFieldsSchema = z.object({
  firstName: nameSchema,
  lastName: lastName.optional(),
  ageGroup: ageGroupSchema.optional(),
  side: z.enum(GUEST_SIDES).nullable().optional(),
  groupName: textSchema(80).nullable().optional(),
  tags: z.array(tagSchema).max(LIMITS.maxTagsPerGuest).optional(),
  needsTransfer: z.boolean().optional(),
  needsLodging: z.boolean().optional(),
  /** Private to the couple and their team; guests never see it. */
  logisticsNote: textSchema(500).nullable().optional(),
});
export const createGuestSchema = guestFieldsSchema;
export const updateGuestSchema = guestFieldsSchema.partial().extend({
  /** The household version the form was filled from; the family may have answered since. */
  householdVersion: versionSchema,
});

const householdFields = {
  name: nameSchema.optional(),
  preferredLocale: localeSchema.nullable().optional(),
  /** National or international; stored as E.164. */
  phone: textSchema(32).nullable().optional(),
  email: emailSchema
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  note: textSchema(1000).nullable().optional(),
  plusOnesAllowed: z.number().int().min(0).max(MAX_PLUS_ONES).optional(),
  eventIds: z.array(idSchema).max(50).optional(),
};
export const createHouseholdSchema = z.object({
  ...householdFields,
  /** Omitted eventIds invite the household to every event. */
  guests: z.array(createGuestSchema).min(1).max(LIMITS.maxHouseholdSize),
});
export const updateHouseholdSchema = z.object({
  ...householdFields,
  /** The version the form was filled from; the family may have answered since. */
  version: versionSchema,
  /** Required when uninviting would free seats. */
  confirm: z.boolean().optional(),
});

export const householdParamsSchema = z.object({ weddingId: idSchema, householdId: idSchema });
export const guestParamsSchema = z.object({ weddingId: idSchema, guestId: idSchema });

const yesNo = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true')
  .optional();

export const guestListQuerySchema = z.object({
  search: textSchema(80).optional(),
  /** Narrows "status" and "dish" to one event; without it any event matches. */
  eventId: idSchema.optional(),
  status: z.enum(['invited', 'not_invited', 'answered', ...RSVP_STATUSES]).optional(),
  dish: idSchema.optional(),
  age: z.enum(['children', ...AGE_GROUPS]).optional(),
  side: z.enum(GUEST_SIDES).optional(),
  group: textSchema(80).optional(),
  tag: textSchema(40).optional(),
  transfer: yesNo,
  lodging: yesNo,
  plusOne: yesNo,
  sent: yesNo,
  opened: yesNo,
  responded: yesNo,
  /** Lists deleted guests instead of current ones. */
  deleted: yesNo,
});
export type GuestListQuery = z.input<typeof guestListQuerySchema>;

const selection = {
  guestIds: z.array(idSchema).max(LIMITS.maxGuestsPerWedding).default([]),
  householdIds: z.array(idSchema).max(LIMITS.maxGuestsPerWedding).default([]),
};
const count = z.number().int().nonnegative();
export const confirmedDayContactsSchema = count.max(LIMITS.maxDayContactsPerWedding);
const queryCount = z.string().regex(/^\d+$/).transform(Number).pipe(count);
export const guestRemovalQuerySchema = confirmQuerySchema.extend({
  confirmedGuestIds: z
    .string()
    .transform((value) => value.split(','))
    .pipe(z.array(idSchema).max(LIMITS.maxHouseholdSize))
    .optional(),
  confirmedDayContacts: queryCount.pipe(confirmedDayContactsSchema).optional(),
  confirmedSeats: queryCount.optional(),
  confirmedDietaryNotes: queryCount.optional(),
});
export type GuestRemovalConfirmation = z.output<typeof guestRemovalQuerySchema>;

export const bulkGuestsSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('invite'),
    ...selection,
    eventIds: z.array(idSchema).min(1).max(50),
  }),
  z.object({
    action: z.literal('uninvite'),
    ...selection,
    eventIds: z.array(idSchema).min(1).max(50),
    confirm: z.boolean().default(false),
  }),
  z.object({
    action: z.literal('tags'),
    ...selection,
    add: z.array(tagSchema).max(LIMITS.maxTagsPerGuest).default([]),
    remove: z.array(tagSchema).max(LIMITS.maxTagsPerGuest).default([]),
  }),
  z.object({
    action: z.literal('delete'),
    ...selection,
    confirm: z.boolean().default(false),
    confirmedGuestIds: z.array(idSchema).max(LIMITS.maxGuestsPerWedding).optional(),
    confirmedDayContacts: confirmedDayContactsSchema.optional(),
    confirmedSeats: count.optional(),
    confirmedDietaryNotes: count.optional(),
  }),
  z.object({ action: z.literal('restore'), ...selection }),
]);
export type BulkGuestsInput = z.input<typeof bulkGuestsSchema>;
export interface GuestRemovalImpact {
  /** Resolved under the lock for household and bulk removals. */
  guestIds?: string[];
  guestNames?: string[];
  seats: number;
  dietaryNotes: number;
  dayContacts?: number;
}

export const bulkResultSchema = z.strictObject({ guests: z.number(), households: z.number() });
export type BulkResultDto = z.infer<typeof bulkResultSchema>;

export const guestResponseSchema = z.strictObject({
  eventId: z.string(),
  status: rsvpStatusSchema,
  menuOptionId: z.string().nullable(),
  source: z.enum(['user', 'guest', 'system']),
  respondedAt: z.string().nullable(),
});

export const guestSchema = z.strictObject({
  id: z.string(),
  householdId: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  ageGroup: ageGroupSchema,
  side: z.enum(GUEST_SIDES).nullable(),
  groupName: z.string().nullable(),
  tags: z.array(z.string()),
  isPlusOne: z.boolean(),
  needsTransfer: z.boolean(),
  needsLodging: z.boolean(),
  logisticsNote: z.string().nullable(),
  deletedAt: z.string().nullable(),
  responses: z.array(guestResponseSchema),
  seats: z.array(z.strictObject({ eventId: z.string(), tableLabel: z.string().nullable() })),
  /** null when the caller may not see dietary data. */
  hasDietary: z.boolean().nullable(),
});
export type GuestDto = z.infer<typeof guestSchema>;

export const householdSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  preferredLocale: localeSchema.nullable(),
  phoneE164: z.string().nullable(),
  email: z.string().nullable(),
  note: z.string().nullable(),
  plusOnesAllowed: z.number(),
  version: z.number(),
  eventIds: z.array(z.string()),
  linkStatus: z.enum(LINK_STATUSES),
  sentAt: z.string().nullable(),
  firstOpenedAt: z.string().nullable(),
  respondedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
  /** The household's message to the couple. */
  message: z.string().nullable(),
  guests: z.array(guestSchema),
});
export type HouseholdDto = z.infer<typeof householdSchema>;
export type AddedGuestDto = HouseholdDto & { createdGuestId: string };

export const eventCountersSchema = z.strictObject({
  eventId: z.string(),
  invited: z.number(),
  opened: z.number(),
  answered: z.number(),
  coming: z.number(),
  notComing: z.number(),
  pending: z.number(),
  children: z.number(),
  childrenComing: z.number(),
  notSent: z.number(),
  byDish: z.array(z.strictObject({ menuOptionId: z.string().nullable(), count: z.number() })),
});

export const guestTotalsSchema = z.strictObject({
  households: z.number(),
  guests: z.number(),
  notSentHouseholds: z.number(),
  openedHouseholds: z.number(),
  respondedHouseholds: z.number(),
});

export const guestListSchema = z.strictObject({
  /** Households with at least one matching guest, carrying the matching guests only. */
  households: z.array(householdSchema),
  matched: z.number(),
  /** Totals and counters cover the whole list, whatever the filters. */
  totals: guestTotalsSchema,
  counters: z.array(eventCountersSchema),
  groups: z.array(z.string()),
  tags: z.array(z.string()),
});
export type GuestListDto = z.infer<typeof guestListSchema>;

export const dietaryInputSchema = z.object({
  text: dietaryTextSchema,
  /** "I am responsible for this person and they agree": without it nothing is stored. */
  consentAttested: z.boolean(),
  /** The text that was on the screen; an older page omits it. */
  consent: z.object({ version: z.string().max(40), locale: localeSchema }).optional(),
});
export const dietaryListSchema = z.strictObject({
  notes: z.array(
    z.strictObject({
      guestId: z.string(),
      guestName: z.string(),
      text: z.string(),
      consentSource: z.enum(['guest', 'couple']),
      consentAt: z.string(),
    }),
  ),
});
export type DietaryListDto = z.infer<typeof dietaryListSchema>;

// --- Export -------------------------------------------------------------------

export const guestExportQuerySchema = z.object({
  format: z.enum(['csv', 'xlsx']).default('csv'),
  /** Adds the dietary column; needs that permission and marks the file as sensitive. */
  dietary: yesNo,
  /** Language of the column names; defaults to the caller's. */
  locale: localeSchema.optional(),
});
export type GuestExportQuery = z.input<typeof guestExportQuerySchema>;

// --- Split and merge ----------------------------------------------------------

export const splitHouseholdSchema = z.object({
  /** The household's version as last read. */
  version: versionSchema,
  /** The people who leave. The household they leave keeps its link. */
  guestIds: z
    .array(idSchema)
    .min(1)
    .max(LIMITS.maxHouseholdSize)
    .transform((ids) => [...new Set(ids)]),
  name: householdFields.name,
  preferredLocale: householdFields.preferredLocale,
  phone: householdFields.phone,
  email: householdFields.email,
  /** Defaults to the companions who move. */
  plusOnesAllowed: householdFields.plusOnesAllowed,
});
export const splitResultSchema = z.strictObject({
  original: householdSchema,
  created: householdSchema,
});
export type SplitResultDto = z.infer<typeof splitResultSchema>;

/** The household in the path stays; `sourceId` is folded into it. */
export const mergePreviewSchema = z.object({ sourceId: idSchema });
export const mergeHouseholdsSchema = z.object({
  sourceId: idSchema,
  version: versionSchema,
  sourceVersion: versionSchema,
  name: householdFields.name,
  preferredLocale: householdFields.preferredLocale,
  phone: householdFields.phone,
  email: householdFields.email,
});

export const MERGE_CONFLICTS = [
  'phone',
  'email',
  'locale',
  'note',
  'message',
  'opted_out',
  /** The kept household's link was withdrawn; the other family's link will open the result. */
  'link_revoked',
  'plus_ones_capped',
  'too_large',
] as const;

export const mergePreviewResultSchema = z.strictObject({
  version: z.number(),
  sourceVersion: z.number(),
  /** False when the merge would be refused (too_large). */
  allowed: z.boolean(),
  result: z.strictObject({
    name: z.string(),
    preferredLocale: localeSchema.nullable(),
    phoneE164: z.string().nullable(),
    email: z.string().nullable(),
    plusOnesAllowed: z.number(),
    eventIds: z.array(z.string()),
    guests: z.number(),
  }),
  /** Events a person gets invited to by this merge; their answers start as pending. */
  addedInvites: z.array(z.strictObject({ guestId: z.string(), eventIds: z.array(z.string()) })),
  conflicts: z.array(
    z.strictObject({
      code: z.enum(MERGE_CONFLICTS),
      kept: z.string().nullable(),
      dropped: z.string().nullable(),
    }),
  ),
  /** Seating rules that will be rewritten, or removed because one party remains. */
  rules: z.array(
    z.strictObject({
      ruleId: z.string(),
      eventId: z.string(),
      type: z.enum(['apart', 'together']),
      outcome: z.enum(['rewritten', 'removed']),
    }),
  ),
});
export type MergePreviewDto = z.infer<typeof mergePreviewResultSchema>;
export type SplitHouseholdInput = z.input<typeof splitHouseholdSchema>;
export type MergeHouseholdsInput = z.input<typeof mergeHouseholdsSchema>;

// --- Import -------------------------------------------------------------------

export const columnMappingSchema = z.partialRecord(
  z.enum(IMPORT_FIELDS),
  z.number().int().min(0).max(100),
);

/** A new paste, or a new column mapping for a list sent before. Files use multipart "file". */
export const importPreviewSchema = z.object({
  text: z.string().max(200_000).transform(cleanText).optional(),
  importId: z.uuid().optional(),
  hasHeader: z.boolean().optional(),
  mapping: columnMappingSchema.optional(),
});
export const importCommitSchema = z.object({
  importId: z.uuid(),
  hasHeader: z.boolean().optional(),
  mapping: columnMappingSchema.optional(),
  skipDuplicates: z.boolean().default(true),
  eventIds: z.array(idSchema).max(50).optional(),
});

export const importPreviewResultSchema = z.strictObject({
  importId: z.string(),
  source: z.enum(['text', 'csv', 'xlsx']),
  encoding: z.string().nullable(),
  hasHeader: z.boolean(),
  mapping: columnMappingSchema,
  columns: z.array(
    z.strictObject({
      index: z.number(),
      header: z.string().nullable(),
      sample: z.array(z.string()),
    }),
  ),
  households: z.array(
    z.strictObject({
      name: z.string(),
      phoneE164: z.string().nullable(),
      email: z.string().nullable(),
      plusOnes: z.number(),
      guests: z.array(
        z.strictObject({
          row: z.number(),
          firstName: z.string(),
          lastName: z.string(),
          ageGroup: ageGroupSchema,
          side: z.enum(GUEST_SIDES).nullable(),
          groupName: z.string().nullable(),
          tags: z.array(z.string()),
        }),
      ),
    }),
  ),
  issues: z.array(
    z.strictObject({
      row: z.number(),
      code: z.enum(IMPORT_ISSUE_CODES),
      field: z.string().optional(),
      fatal: z.boolean(),
    }),
  ),
  duplicates: z.array(
    z.strictObject({ row: z.number(), name: z.string(), kind: z.enum(['existing', 'file']) }),
  ),
  /** Languages named in the list that the wedding does not offer yet. */
  disabledLocales: z.array(z.strictObject({ locale: localeSchema, households: z.number() })),
  summary: z.strictObject({
    households: z.number(),
    guests: z.number(),
    plusOnes: z.number(),
    skippedRows: z.number(),
    existingDuplicates: z.number(),
  }),
});
export type ImportPreviewDto = z.infer<typeof importPreviewResultSchema>;

export const importResultSchema = z.strictObject({
  households: z.number(),
  guests: z.number(),
  /** Guests left out because they were already on the list. */
  skipped: z.number(),
  /** True when this import had been committed before and nothing changed now. */
  repeated: z.boolean(),
});
export type ImportResultDto = z.infer<typeof importResultSchema>;

export type CreateHouseholdInput = z.input<typeof createHouseholdSchema>;
export type UpdateHouseholdInput = z.input<typeof updateHouseholdSchema>;
export type CreateGuestInput = z.input<typeof createGuestSchema>;
export type UpdateGuestInput = z.input<typeof updateGuestSchema>;
export type DietaryInput = z.input<typeof dietaryInputSchema>;
export type ImportPreviewInput = z.input<typeof importPreviewSchema>;
export type ImportCommitInput = z.input<typeof importCommitSchema>;
