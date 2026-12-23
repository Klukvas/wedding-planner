/** Captures of the running product filled with demo data, one set per language. */
import type { Locale } from '@wp/config/locales';
import { shots as en } from './shots/en';
import { shots as pl } from './shots/pl';
import { shots as uk } from './shots/uk';

export const SHOTS: Record<Locale, typeof uk> = { uk, pl, en };
