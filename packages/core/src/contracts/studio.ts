import { z } from 'zod';
import { idSchema, nameSchema } from './common.js';

export const createStudioSchema = z.object({
  name: nameSchema,
  isVenue: z.boolean().default(false),
});
export const studioParamsSchema = z.object({ studioId: idSchema });

export type CreateStudioInput = z.input<typeof createStudioSchema>;

export interface StudioDto {
  id: string;
  name: string;
  isVenue: boolean;
  subdomain: string | null;
  role: 'owner' | 'member';
  subscriptionActive: boolean;
}
