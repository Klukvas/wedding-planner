/** Request and response contracts of the print area. */
import { z } from 'zod';
import { idSchema, localeSchema } from './common.js';

export const PDF_KINDS = [
  'floor_plan',
  'seating_list',
  'table_cards',
  'place_cards',
  'kitchen_summary',
  'print_package',
  'timeline',
] as const;
export const EXPORT_KINDS = [...PDF_KINDS, 'kitchen_csv'] as const;
export type PrintKind = (typeof EXPORT_KINDS)[number];

/** Documents that describe one hall; the others may cover every event. */
export const EVENT_KINDS_REQUIRED: readonly PrintKind[] = [
  'floor_plan',
  'seating_list',
  'table_cards',
  'place_cards',
  'print_package',
];

/** Documents that can carry allergy notes. */
export const DIETARY_KINDS: readonly PrintKind[] = [
  'kitchen_summary',
  'kitchen_csv',
  'print_package',
];

export const createExportSchema = z
  .strictObject({
    kind: z.enum(EXPORT_KINDS),
    eventId: idSchema.optional(),
    /** Language of the document; the wedding's default when omitted. */
    locale: localeSchema.optional(),
    /** Sheet of the hall plan. Cards and lists are always A4. */
    paper: z.enum(['a4', 'a3']).default('a3'),
    /** Guest names on the hall plan and on the table cards. */
    names: z.boolean().default(false),
    /** Include allergy and diet notes; needs the dietary permission. */
    dietary: z.boolean().default(false),
    /** Say who has each note, for serving. */
    allergyNames: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    if (!value.eventId && EVENT_KINDS_REQUIRED.includes(value.kind)) {
      ctx.addIssue({ code: 'custom', path: ['eventId'], message: 'required' });
    }
    if (value.dietary && !DIETARY_KINDS.includes(value.kind)) {
      ctx.addIssue({ code: 'custom', path: ['dietary'], message: 'not_applicable' });
    }
  });
export type CreateExportInput = z.input<typeof createExportSchema>;

export const exportParamsSchema = z.object({ weddingId: idSchema, exportId: idSchema });
export const exportDownloadQuerySchema = z.strictObject({
  expires: z.coerce.number().int().positive(),
  signature: z.string().max(100),
});

export const exportSchema = z.strictObject({
  id: z.string(),
  kind: z.string(),
  eventId: z.string().nullable(),
  status: z.enum(['queued', 'running', 'done', 'failed']),
  /** 0 to 100. */
  progress: z.number(),
  errorCode: z.string().nullable(),
  locale: localeSchema,
  /** The options it was asked with, to tell files apart and to make one again. */
  paper: z.enum(['a4', 'a3']),
  names: z.boolean(),
  allergyNames: z.boolean(),
  containsSensitive: z.boolean(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  /** The file is deleted at this moment. */
  expiresAt: z.string().nullable(),
  expired: z.boolean(),
  /** What it was made from has changed since; make it again. */
  outdated: z.boolean(),
  fileName: z.string().nullable(),
  sizeBytes: z.number().nullable(),
  /** Signed for the caller and short lived; fetch the list again for a fresh one. */
  downloadUrl: z.string().nullable(),
});
export type ExportDto = z.infer<typeof exportSchema>;

export const exportListSchema = z.strictObject({
  exports: z.array(exportSchema),
  /** PDF documents need the Full plan; the kitchen CSV does not. */
  pdfIncluded: z.boolean(),
  /** For the link to /find/{slug}; null while the finder is off. */
  finderSlug: z.string().nullable(),
});
export type ExportListDto = z.infer<typeof exportListSchema>;
