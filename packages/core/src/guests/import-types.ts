export type ImportAgeGroup = 'adult' | 'infant' | 'child' | 'teen';
export type ImportSide = 'partner1' | 'partner2' | 'both';

export interface ImportGuest {
  /** 1-based line or row in the source, header included. */
  row: number;
  firstName: string;
  lastName: string;
  ageGroup: ImportAgeGroup;
  side: ImportSide | null;
  groupName: string | null;
  tags: string[];
  needsTransfer: boolean;
  needsLodging: boolean;
}

export interface ImportHousehold {
  /** Empty means "name it after the guests". */
  name: string | null;
  phoneE164: string | null;
  email: string | null;
  note: string | null;
  preferredLocale: 'uk' | 'pl' | 'en' | null;
  plusOnes: number;
  guests: ImportGuest[];
}

/** Unnamed companions one household may bring. */
export const MAX_PLUS_ONES = 10;

export const IMPORT_ISSUE_CODES = [
  'missing_name',
  'name_too_long',
  'invalid_phone',
  'invalid_email',
  'unknown_value',
  'value_too_long',
  'household_too_large',
  'too_many_plus_ones',
] as const;
export type ImportIssueCode = (typeof IMPORT_ISSUE_CODES)[number];

export interface ImportIssue {
  row: number;
  code: ImportIssueCode;
  field?: string;
  /** A fatal row is left out; otherwise only the field is dropped. */
  fatal: boolean;
}

export interface ParsedImport {
  households: ImportHousehold[];
  issues: ImportIssue[];
}

export interface ImportLimits {
  maxHouseholdSize: number;
  maxTags: number;
}
