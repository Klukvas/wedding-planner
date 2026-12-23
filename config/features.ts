/**
 * Release switches. A disabled feature disappears from navigation and its API answers 404.
 * Override per environment with FEATURE_<UPPER_SNAKE_NAME>=on|off.
 */
export const FEATURE_DEFAULTS = {
  timeline: true,
  planVersions: true,
  allTemplates: true,
  budget: true,
  studioBranding: true,
  aiAssistant: true,
  annualBilling: false,
} as const;

export type FeatureKey = keyof typeof FEATURE_DEFAULTS;
export type Features = Record<FeatureKey, boolean>;

export function featureEnvName(key: FeatureKey): string {
  return `FEATURE_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
}

export function getFeatures(env: Record<string, string | undefined> = process.env): Features {
  const out = {} as Features;
  for (const key of Object.keys(FEATURE_DEFAULTS) as FeatureKey[]) {
    const raw = env[featureEnvName(key)]?.toLowerCase();
    out[key] = raw === 'on' ? true : raw === 'off' ? false : FEATURE_DEFAULTS[key];
  }
  return out;
}
