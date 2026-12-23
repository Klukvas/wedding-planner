import { LIMITS } from '@wp/config/limits';
import { parseAmount } from '../money.js';

/**
 * What a money field holds. Too large is its own answer: the server would refuse it as a whole
 * request, and nothing on the form would show which field was at fault.
 */
export function readAmount(input: string): { minor: number } | { error: 'invalid' | 'too_large' } {
  const minor = parseAmount(input);
  // Longer than any amount the parser takes is still a number, only an impossible one.
  if (minor === null && !/^\d{13,}([.,]\d{1,2})?$/.test(input.replace(/\s/g, ''))) {
    return { error: 'invalid' };
  }
  return minor === null || minor > LIMITS.maxAmountMinor ? { error: 'too_large' } : { minor };
}
