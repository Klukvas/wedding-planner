import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import { emailSchema, localeSchema, nameSchema } from './common.js';

const newPassword = z.string().min(LIMITS.passwordMinLength).max(LIMITS.passwordMaxLength);
const emailToken = z.string().min(20).max(200);

export const registerSchema = z.object({
  email: emailSchema,
  password: newPassword,
  name: nameSchema,
  locale: localeSchema,
});
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(LIMITS.passwordMaxLength),
});
export const verifyEmailSchema = z.object({ token: emailToken });
export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({ token: emailToken, password: newPassword });
export const updateProfileSchema = z
  .object({ name: nameSchema.optional(), locale: localeSchema.optional() })
  .refine((value) => value.name !== undefined || value.locale !== undefined, 'empty_update');

export type RegisterInput = z.input<typeof registerSchema>;
export type LoginInput = z.input<typeof loginSchema>;
export type ResetPasswordInput = z.input<typeof resetPasswordSchema>;
export type UpdateProfileInput = z.input<typeof updateProfileSchema>;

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
