import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { featureEnvName, getFeatures } from '../features.js';
import { FONT_WHITELIST } from '../fonts.js';
import { fromRoot } from '../paths.js';
import { isOffered, PLAN_KEYS, PLAN_SEED } from '../plans.js';
import { apiPort, databaseUrl, redisUrl, testRedisUrl, webPort } from '../runtime.js';

describe('runtime slots', () => {
  it('separates ports, database and Redis db per slot', () => {
    const env = { WP_SLOT: '2' };
    expect(webPort(env)).toBe(3020);
    expect(apiPort(env)).toBe(4020);
    expect(databaseUrl(env)).toMatch(/\/wedding_2$/);
    expect(redisUrl(env)).toMatch(/\/2$/);
    expect(testRedisUrl(env)).toMatch(/\/10$/);
  });

  it('lets explicit variables win and rejects a bad slot', () => {
    expect(webPort({ WP_SLOT: '1', WEB_PORT: '8080' })).toBe(8080);
    expect(() => webPort({ WP_SLOT: 'x' })).toThrow();
  });
});

describe('plan seed', () => {
  it('defines every plan once with a price per currency and interval', () => {
    expect(PLAN_SEED.map((p) => p.key).sort()).toEqual([...PLAN_KEYS].sort());
    for (const plan of PLAN_SEED) {
      const ids = plan.prices.map((p) => `${p.currency}:${p.interval}`);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('matches the brief for the free and full couple plans', () => {
    const [free, full] = PLAN_SEED;
    expect(free!.limits).toMatchObject({ maxTables: 5, aiGenerations: 3 });
    expect(free!.features.watermark).toBe(true);
    expect(full!.limits).toMatchObject({ maxTables: null, aiGenerations: 30 });
    expect(full!.prices).toEqual([{ currency: 'USD', interval: 'once', amountMinor: 3900 }]);
  });

  it('offers only the seeded prices, so dropped rows stay in the database unsold', () => {
    expect(isOffered({ planKey: 'couple_full', currency: 'USD', interval: 'once' })).toBe(true);
    expect(isOffered({ planKey: 'studio_pro', currency: 'USD', interval: 'year' })).toBe(true);
    expect(isOffered({ planKey: 'couple_full', currency: 'UAH', interval: 'once' })).toBe(false);
    expect(isOffered({ planKey: 'couple_full', currency: 'PLN', interval: 'once' })).toBe(false);
    expect(isOffered({ planKey: 'couple_full', currency: 'USD', interval: 'month' })).toBe(false);
    expect(isOffered({ planKey: 'couple_free', currency: 'USD', interval: 'once' })).toBe(false);
  });
});

describe('feature flags', () => {
  it('keeps legal documents off unless explicitly enabled', () => {
    expect(getFeatures({}).legalDocuments).toBe(false);
    expect(getFeatures({ FEATURE_LEGAL_DOCUMENTS: 'on' }).legalDocuments).toBe(true);
  });

  it.each(['constructor', '__proto__'])('rejects inherited switch names like %s', (value) => {
    expect(() => getFeatures({ FEATURE_LEGAL_DOCUMENTS: value })).toThrow(
      'FEATURE_LEGAL_DOCUMENTS',
    );
  });

  it('are overridable per environment', () => {
    expect(featureEnvName('planVersions')).toBe('FEATURE_PLAN_VERSIONS');
    expect(getFeatures({ FEATURE_BUDGET: 'off', FEATURE_ANNUAL_BILLING: 'on' })).toMatchObject({
      budget: false,
      annualBilling: true,
      timeline: true,
    });
  });
});

describe('feature flag values', () => {
  it.each(['true', '1', 'on', 'TRUE'])('reads %s as on', (value) => {
    expect(getFeatures({ FEATURE_ANNUAL_BILLING: value }).annualBilling).toBe(true);
  });

  it.each(['false', '0', 'off'])('reads %s as off', (value) => {
    expect(getFeatures({ FEATURE_BUDGET: value }).budget).toBe(false);
  });

  it('refuses anything else and keeps the default for an empty value', () => {
    expect(() => getFeatures({ FEATURE_BUDGET: 'yes' })).toThrow('FEATURE_BUDGET');
    expect(getFeatures({ FEATURE_BUDGET: '' }).budget).toBe(true);
  });
});

describe('font whitelist', () => {
  // Glyph coverage is checked here as soon as families are listed.
  it('lists only files that exist in the repository', () => {
    for (const family of FONT_WHITELIST) {
      for (const file of family.files) expect(existsSync(fromRoot(file.path))).toBe(true);
    }
  });
});
