/** Request and response contracts of the ai area. */
import { z } from 'zod';
import { AI_BUDGET } from '../site/ai.js';
import { idSchema, localeSchema, textSchema } from './common.js';
import { siteImageSchema, TEMPLATE_KEYS, themeTokensSchema } from './site.js';

export const AI_SLOTS = ['vignette', 'background', 'monogram', 'hero'] as const;
export type AiSlot = (typeof AI_SLOTS)[number];

export const designRequestSchema = z.strictObject({
  /** The couple's own words about the mood. */
  mood: textSchema(500, 3),
  locale: localeSchema,
  templateKey: z.enum(TEMPLATE_KEYS),
});
export type DesignRequest = z.infer<typeof designRequestSchema>;

export const imageRequestSchema = z.strictObject({
  idea: textSchema(200, 3),
  slot: z.enum(AI_SLOTS),
  templateKey: z.enum(TEMPLATE_KEYS),
});
export type ImageGenerationRequest = z.infer<typeof imageRequestSchema>;

export const designProposalSchema = z.strictObject({
  title: z.string(),
  tokens: themeTokensSchema,
  fontPair: z.number().int(),
  intro: z.string(),
  lead: z.string(),
  ornament: z.string(),
});
export type DesignProposal = z.infer<typeof designProposalSchema>;

export const designResultSchema = z.strictObject({
  proposals: z.array(designProposalSchema).min(1).max(AI_BUDGET.proposals.max),
});
export type DesignResult = z.infer<typeof designResultSchema>;

export const aiGenerationSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(['design', 'image']),
  status: z.enum(['running', 'done', 'failed']),
  /** What is being worked on while running. */
  stage: z.enum(['waiting', 'writing', 'painting', 'finishing']),
  createdAt: z.string(),
  /** True when an earlier result for the same request was returned; nothing was spent. */
  cached: z.boolean(),
  request: z.strictObject({
    text: z.string(),
    templateKey: z.enum(TEMPLATE_KEYS),
    locale: localeSchema.optional(),
    slot: z.enum(AI_SLOTS).optional(),
  }),
  proposals: z.array(designProposalSchema).optional(),
  image: siteImageSchema.optional(),
});
export type AiGenerationDto = z.infer<typeof aiGenerationSchema>;

export const aiStateSchema = z.strictObject({
  quota: z.strictObject({
    limit: z.number().nullable(),
    used: z.number(),
    remaining: z.number().nullable(),
  }),
  /** True once the money set aside for one wedding is used up. */
  budgetExhausted: z.boolean(),
  /** The local stand-in is answering instead of a real generator. */
  stub: z.strictObject({ texts: z.boolean(), images: z.boolean() }),
  generations: z.array(aiGenerationSchema),
});
export type AiStateDto = z.infer<typeof aiStateSchema>;

export const aiParamsSchema = z.object({ generationId: idSchema });
