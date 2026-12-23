import type { Features } from '@wp/config/features';
import type { PlanOfferDto, PricingDto } from '@wp/core/contracts/billing';
import type { PlanRow } from './couple-billing';

/** What Full gives over Free, from the plans the API sells; switched-off features are left out. */
export function planRows(pricing: PricingDto, on: Features): PlanRow[] {
  const find = (key: PlanOfferDto['key']) => pricing.plans.find((plan) => plan.key === key)!;
  const free = find('couple_free');
  const full = find('couple_full');
  const row = (key: string, value: (plan: PlanOfferDto) => PlanRow['free']): PlanRow => ({
    key,
    free: value(free),
    full: value(full),
  });
  return [
    row('tables', (p) => p.limits.maxTables),
    row('pdf', (p) => p.features.pdfExport ?? false),
    row('rules', (p) => Boolean(p.features.seatingRules && p.features.autoseat)),
    ...(on.aiAssistant ? [row('ai', (p) => p.limits.aiGenerations)] : []),
    ...(on.budget ? [row('budget', (p) => p.features.budget ?? false)] : []),
    ...(on.timeline ? [row('timeline', (p) => p.features.timeline ?? false)] : []),
    row('watermark', (p) => !p.features.watermark),
  ];
}
