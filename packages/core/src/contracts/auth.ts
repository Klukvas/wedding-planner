import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import { emailSchema, idSchema, localeSchema, nameSchema } from './common.js';
import type { Acceptance } from './legal-documents.js';

const newPassword = z.string().min(LIMITS.passwordMinLength).max(LIMITS.passwordMaxLength);
const emailToken = z.string().min(20).max(200);

export const registerSchema = z.object({
  email: emailSchema,
  password: newPassword,
  name: nameSchema,
  locale: localeSchema,
  // Only the service knows whether to validate this or ignore it, including from old tabs.
  acceptance: z.unknown().optional(),
});
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(LIMITS.passwordMaxLength),
});
export const verifyEmailSchema = z.object({ token: emailToken });
export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({ token: emailToken, password: newPassword });
export const changePasswordSchema = z.strictObject({
  currentPassword: z.string().min(1).max(LIMITS.passwordMaxLength),
  newPassword,
});
export const sessionParamsSchema = z.object({ sessionId: idSchema });
export const updateProfileSchema = z
  .object({ name: nameSchema.optional(), locale: localeSchema.optional() })
  .refine((value) => value.name !== undefined || value.locale !== undefined, 'empty_update');

export type RegisterInput = Omit<z.input<typeof registerSchema>, 'acceptance'> & {
  acceptance?: Acceptance;
};
export type LoginInput = z.input<typeof loginSchema>;
export type ResetPasswordInput = z.input<typeof resetPasswordSchema>;
export type UpdateProfileInput = z.input<typeof updateProfileSchema>;

export type ChangePasswordInput = z.input<typeof changePasswordSchema>;

export interface SessionDto {
  id: string;
  /** Browser and system, e.g. "Safari, iPhone"; null when the browser did not say. */
  device: string | null;
  createdAt: string;
  /** Updated about once a day. */
  lastSeenAt: string;
  current: boolean;
}

export interface UserDto {
  id: string;
  email: string;
  name: string;
  locale: z.infer<typeof localeSchema>;
  emailVerified: boolean;
}

export interface MeResponse {
  user: UserDto;
  /** Value for the x-csrf-token header of mutating requests. */
  csrfToken: string;
  studios: { id: string; name: string; role: 'owner' | 'member'; isVenue: boolean }[];
}
