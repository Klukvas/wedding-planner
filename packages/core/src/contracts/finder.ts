/** Request and response contracts of the public "find your table". */
import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import type { Locale } from '@wp/config/locales';
import type { Primitive } from '../floor/draw.js';
import type { HallPart } from '../floor/hall-shape.js';
import { textSchema } from './common.js';
import type { ThemeOverrides } from './site.js';
import type { BrandDto } from './studio.js';

export const finderSlugSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const letters = (value: string) => value.match(/\p{L}/gu)?.length ?? 0;

export const finderSearchSchema = z.strictObject({
  q: textSchema(60).refine((value) => letters(value) >= LIMITS.finderMinQueryLength, 'too_short'),
});

export interface FinderInfoDto {
  /** `open` only inside the window around an event; search answers only then. */
  state: 'open' | 'not_yet' | 'ended';
  /** First day the search will answer, when it has not opened yet. */
  opensOn: string | null;
  partner1Name: string;
  partner2Name: string;
  locales: Locale[];
  defaultLocale: Locale;
  brand: BrandDto;
  templateKey: string;
  tokens: ThemeOverrides;
}

/** What the couple sees of the finder, with what would send a guest to the wrong table. */
export interface FinderSettingsDto {
  enabled: boolean;
  /** For the link to /find/{slug}; null while the finder is off. */
  slug: string | null;
  daysBefore: number;
  daysAfter: number;
  /** Events with tables whose number repeats or is missing. */
  tableWarnings: { eventId: string; duplicates: string[]; unlabelled: number }[];
}

export interface FinderTableDto {
  id: string;
  label: string | null;
  x: number;
  y: number;
  rotation: number;
  /** Outline of the table top, around its centre. No chairs, no names. */
  shapes: Primitive[];
  /** Where its number stands on the plan, and the upright box it has there. */
  labelAt: { x: number; y: number };
  labelRoom: { width: number; height: number };
}

/** What a guest orients by. Never the words written on the plan. */
export interface FinderFixtureDto {
  type: 'stage' | 'dance_floor' | 'bar' | 'column' | 'entrance';
  x: number;
  y: number;
  rotation: number;
  w: number;
  h: number;
  shapes: Primitive[];
}

export interface FinderEventDto {
  id: string;
  kind: string;
  title: Partial<Record<Locale, string>> | null;
  date: string;
  plan: {
    widthCm: number;
    heightCm: number;
    parts: HallPart[];
    tables: FinderTableDto[];
    fixtures: FinderFixtureDto[];
  };
}

export interface FinderMatchDto {
  firstName: string;
  /** First letter of the surname only. */
  lastInitial: string;
  seats: { eventId: string; tableId: string; tableLabel: string | null }[];
}

export interface FinderResultDto {
  matches: FinderMatchDto[];
  /** Halls of the events the matches sit at. */
  events: FinderEventDto[];
}
