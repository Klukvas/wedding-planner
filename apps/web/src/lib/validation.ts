import { LIMITS } from '@wp/config/limits';

// Instant feedback only; the API applies the contracts and has the last word. Kept free of the
// schema library so that auth pages stay small.
export type FieldProblem =
  | 'emailRequired'
  | 'emailInvalid'
  | 'passwordRequired'
  | 'passwordShort'
  | 'nameRequired'
  | 'studioRequired'
  | 'termsRequired';

export function checkEmail(value: string): FieldProblem | null {
  const email = value.trim();
  if (!email) return 'emailRequired';
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? null : 'emailInvalid';
}

export const checkPassword = (value: string): FieldProblem | null =>
  value ? null : 'passwordRequired';

export function checkNewPassword(value: string): FieldProblem | null {
  if (!value) return 'passwordRequired';
  return value.length < LIMITS.passwordMinLength ? 'passwordShort' : null;
}

export const checkRequired = (value: string, problem: FieldProblem): FieldProblem | null =>
  value.trim() ? null : problem;
