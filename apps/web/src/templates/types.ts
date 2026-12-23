/**
 * The template contract. To add a template:
 *
 * 1. Create `templates/<key>/` with a `Card` server component and its CSS module. The key must be
 *    one of TEMPLATE_KEYS in `@wp/core/contracts/site`.
 * 2. Export an `InvitationTemplate` from `templates/<key>/index.ts` and import there the font
 *    CSS of every pair it declares (`@/styles/fonts/<family>.css`; Cormorant Garamond is global).
 * 3. Add it to `registry.ts`, its name to `invitation.templates.<key>` in all three dictionaries,
 *    and its display face to `lib/fit-metrics.generate.mjs` if it is not there yet.
 *
 * Rules for a Card:
 * - No client script. It is rendered in the guest page, in a scaled preview and later in print.
 * - Size everything from the card itself (`container-type: inline-size` and `cqi` units, with a
 *   plain fallback declared first), never from the viewport width.
 * - Colours and faces only through the `--inv-*` custom properties set by TemplateScope.
 * - Names go through `lib/fit.ts`: they must survive 25+ characters, double surnames and a
 *   single letter.
 * - All text is plain text from CardData; never inject couple data as markup.
 * - Ornaments are decorative (`aria-hidden`); a photo slot needs alternative text.
 */
import type { Locale } from '@wp/config/locales';
import type { ThemeTokens, TemplateKey } from '@wp/core/contracts/site';
import type { ReactNode } from 'react';

export interface CardData {
  locale: Locale;
  partners: readonly [string, string];
  /** The word between the names. */
  connector: string;
  /** Short title such as "Wedding invitation". */
  overline: string;
  /** Line above the names; may contain a line break. */
  intro: string;
  /** Wall-clock date YYYY-MM-DD in the wedding timezone. */
  date: string;
  /** Capitalised weekday of that date. */
  weekday: string;
  /** "12 червня 2027", for screen readers. */
  dateText: string;
  city: string | null;
  venue: string | null;
  /** First event the reader is invited to. */
  firstEvent: { title: string; time: string } | null;
  /** Photo URLs by slot id; templates without photo slots ignore it. */
  photos?: Readonly<Record<string, { url: string; alt: string }>>;
}

export interface CardProps {
  data: CardData;
  /** Key of the display face, for name fitting. */
  face: string;
  /** "h1" on the guest page, "p" inside previews. */
  namesAs?: 'h1' | 'p';
}

export interface InvitationTemplate {
  key: TemplateKey;
  tokens: ThemeTokens;
  /** Id from FONT_PAIRS used by default. */
  fontPair: number;
  /** Pairs whose CSS the template imports, so an override may choose them. */
  fontPairs: readonly number[];
  ornament: 'olive' | 'umbel' | 'none';
  /** Ids of the photo slots; empty for drawn templates. */
  photoSlots: readonly string[];
  /** Desktop composition: a card beside the details, or the card filling half the screen. */
  layout: 'beside' | 'split';
  Card: (props: CardProps) => ReactNode;
}
