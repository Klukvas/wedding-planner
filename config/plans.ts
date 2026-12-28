/**
 * Seed for the Plan and PlanPrice tables. Seeding only inserts missing keys, so the owner
 * edits numbers in the database and releases never overwrite them.
 */
export const PLAN_KEYS = [
  'couple_free',
  'couple_full',
  'studio_start',
  'studio_pro',
  'studio_brand',
] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];
export type PlanAudience = 'couple' | 'studio';
export type BillingInterval = 'once' | 'month' | 'year';
export type PriceCurrency = 'UAH' | 'PLN' | 'EUR' | 'USD';

/** null means unlimited. */
export interface PlanLimits {
  maxTables: number | null;
  aiGenerations: number | null;
  maxActiveWeddings: number | null;
  teamSize: number | null;
}

export interface PlanFeatures {
  watermark: boolean;
  pdfExport: boolean;
  seatingRules: boolean;
  autoseat: boolean;
  budget: boolean;
  timeline: boolean;
  hallTemplates: boolean;
  studioBranding: boolean;
  hidePoweredBy: boolean;
}

export interface PriceSeed {
  currency: PriceCurrency;
  interval: BillingInterval;
  amountMinor: number;
}

export interface PlanSeed {
  key: PlanKey;
  audience: PlanAudience;
  sortOrder: number;
  limits: PlanLimits;
  features: PlanFeatures;
  prices: readonly PriceSeed[];
}

const coupleFullFeatures: PlanFeatures = {
  watermark: false,
  pdfExport: true,
  seatingRules: true,
  autoseat: true,
  budget: true,
  timeline: true,
  hallTemplates: false,
  studioBranding: false,
  hidePoweredBy: false,
};

const studioFeatures: PlanFeatures = { ...coupleFullFeatures };

// Yearly prices are ten months; they are sold only when features.annualBilling is on.
const monthly = (amountMinor: number): PriceSeed[] => [
  { currency: 'USD', interval: 'month', amountMinor },
  { currency: 'USD', interval: 'year', amountMinor: amountMinor * 10 },
];

export const PLAN_SEED: readonly PlanSeed[] = [
  {
    key: 'couple_free',
    audience: 'couple',
    sortOrder: 10,
    limits: { maxTables: 5, aiGenerations: 3, maxActiveWeddings: 1, teamSize: null },
    features: {
      watermark: true,
      pdfExport: false,
      seatingRules: false,
      autoseat: false,
      budget: false,
      timeline: false,
      hallTemplates: false,
      studioBranding: false,
      hidePoweredBy: false,
    },
    prices: [],
  },
  {
    key: 'couple_full',
    audience: 'couple',
    sortOrder: 20,
    limits: { maxTables: null, aiGenerations: 30, maxActiveWeddings: 1, teamSize: null },
    features: coupleFullFeatures,
    prices: [{ currency: 'USD', interval: 'once', amountMinor: 3900 }],
  },
  {
    key: 'studio_start',
    audience: 'studio',
    sortOrder: 30,
    limits: { maxTables: null, aiGenerations: null, maxActiveWeddings: 10, teamSize: 1 },
    features: studioFeatures,
    prices: monthly(2500),
  },
  {
    key: 'studio_pro',
    audience: 'studio',
    sortOrder: 40,
    limits: { maxTables: null, aiGenerations: null, maxActiveWeddings: null, teamSize: 3 },
    features: { ...studioFeatures, hallTemplates: true },
    prices: monthly(5500),
  },
  {
    key: 'studio_brand',
    audience: 'studio',
    sortOrder: 50,
    limits: { maxTables: null, aiGenerations: null, maxActiveWeddings: null, teamSize: 10 },
    features: { ...studioFeatures, hallTemplates: true, studioBranding: true, hidePoweredBy: true },
    prices: monthly(9500),
  },
];

/**
 * Whether a price is on sale: only the seeded ones are. Rows dropped from the seed (UAH and PLN)
 * stay in the database so past payments keep their amounts, but are never offered again.
 */
export function isOffered(price: {
  planKey: string;
  currency: PriceCurrency;
  interval: BillingInterval;
}): boolean {
  return PLAN_SEED.some(
    (plan) =>
      plan.key === price.planKey &&
      plan.prices.some((p) => p.currency === price.currency && p.interval === price.interval),
  );
}
