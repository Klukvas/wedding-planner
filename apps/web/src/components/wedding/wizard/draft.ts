import { isLocale, LOCALES, type Locale } from '@wp/config/locales';
import type { CreateWeddingInput } from '@wp/core/contracts/wedding';
import type { Currency } from '@wp/core/money';

export const PRESETS = ['ceremony', 'banquet', 'afterparty', 'second_day'] as const;
export type Preset = (typeof PRESETS)[number];

export const STEPS = ['names', 'date', 'city', 'events', 'languages'] as const;

export interface EventDraft {
  on: boolean;
  time: string;
  venue: string;
  address: string;
}

export interface WizardDraft {
  step: number;
  partner1: string;
  partner2: string;
  date: string;
  city: string;
  /** Empty: taken from the city. */
  timezone: string;
  currency: Currency | '';
  events: Record<Preset, EventDraft>;
  locales: Locale[];
  defaultLocale: Locale;
}

const event = (on: boolean, time: string): EventDraft => ({ on, time, venue: '', address: '' });

export const emptyDraft = (locale: Locale): WizardDraft => ({
  step: 0,
  partner1: '',
  partner2: '',
  date: '',
  city: '',
  timezone: '',
  currency: '',
  events: {
    ceremony: event(true, '15:00'),
    banquet: event(true, '17:00'),
    afterparty: event(false, '23:00'),
    second_day: event(false, '13:00'),
  },
  locales: [locale],
  defaultLocale: locale,
});

export const storageKey = (userId: string) => `wp:new-wedding:${userId}`;

/** A draft written by an older build or edited by hand must not break the page. */
export function restoreDraft(raw: string | null, locale: Locale): WizardDraft {
  const fresh = emptyDraft(locale);
  if (!raw) return fresh;
  try {
    const saved = JSON.parse(raw) as Partial<WizardDraft>;
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    const locales = LOCALES.filter((l) => saved.locales?.includes(l));
    const events = { ...fresh.events };
    for (const preset of PRESETS) {
      events[preset] = { ...events[preset], ...saved.events?.[preset] };
    }
    return {
      ...fresh,
      step: Math.min(STEPS.length - 1, Math.max(0, Number(saved.step) || 0)),
      partner1: text(saved.partner1),
      partner2: text(saved.partner2),
      date: text(saved.date),
      city: text(saved.city),
      timezone: text(saved.timezone),
      currency: text(saved.currency) as WizardDraft['currency'],
      events,
      locales: locales.length > 0 ? locales : fresh.locales,
      defaultLocale: isLocale(saved.defaultLocale) ? saved.defaultLocale : fresh.defaultLocale,
    };
  } catch {
    return fresh;
  }
}

const nextDay = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export function toInput(
  draft: WizardDraft,
  zone: { timezone: string; currency: Currency },
): CreateWeddingInput {
  return {
    partner1Name: draft.partner1.trim(),
    partner2Name: draft.partner2.trim(),
    date: draft.date,
    city: draft.city.trim(),
    timezone: zone.timezone,
    currency: zone.currency,
    locales: draft.locales,
    defaultLocale: draft.locales.includes(draft.defaultLocale)
      ? draft.defaultLocale
      : draft.locales[0]!,
    events: PRESETS.filter((preset) => draft.events[preset].on).map((preset) => {
      const { time, venue, address } = draft.events[preset];
      return {
        kind: preset,
        startTime: time,
        date: preset === 'second_day' ? nextDay(draft.date) : draft.date,
        venueName: venue.trim() || null,
        address: address.trim() || null,
      };
    }),
  };
}
