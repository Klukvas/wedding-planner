/**
 * Release switches. A disabled feature disappears from navigation and its API answers 404.
 * Override per environment with FEATURE_<UPPER_SNAKE_NAME>=true|false (also 1|0 or on|off).
 */
export const FEATURE_DEFAULTS = {
  timeline: true,
  planVersions: true,
  allTemplates: true,
  budget: true,
  studioBranding: true,
  aiAssistant: true,
  annualBilling: false,
  legalDocuments: false,
} as const;

export type FeatureKey = keyof typeof FEATURE_DEFAULTS;
export type Features = Record<FeatureKey, boolean>;

export function featureEnvName(key: FeatureKey): string {
  return `FEATURE_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
}

const SWITCH: Record<string, boolean> = {
  true: true,
  1: true,
  on: true,
  false: false,
  0: false,
  off: false,
};

/** Throws on a value it cannot read: a flag that is silently ignored looks like it works. */
export function getFeatures(env: Record<string, string | undefined> = process.env): Features {
  const out = {} as Features;
  const invalid: string[] = [];
  for (const key of Object.keys(FEATURE_DEFAULTS) as FeatureKey[]) {
    const name = featureEnvName(key);
    const raw = env[name]?.trim().toLowerCase();
    const value = raw ? SWITCH[raw] : FEATURE_DEFAULTS[key];
    if (typeof value !== 'boolean') invalid.push(name);
    else out[key] = value;
  }
  if (invalid.length > 0) {
    throw new Error(`${invalid.join(', ')} must be true, false, 1, 0, on or off`);
  }
  return out;
}
