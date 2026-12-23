/**
 * The template contract. To add a template:
 *
 * 1. Add its colourways, type pairs and picture slots to `@wp/core/site/templates`, and its key
 *    to TEMPLATE_KEYS in `@wp/core/contracts/site`.
 * 2. Create `templates/<key>/` with a `Card` component and its CSS module.
 * 3. Export it from `templates/<key>/index.ts` with `defineTemplate` and import there the font
 *    CSS of every pair it declares (`@/styles/fonts/<family>.css`; Cormorant Garamond is global).
 * 4. Add it to `registry.ts`, its name to `invitation.templates.<key>` in all three
 *    dictionaries, its link preview to `og/image.tsx`, and its display faces to
 *    `lib/fit-metrics.generate.mjs` if they are not there yet.
 *
 * Rules for a Card:
 * - No client script, hooks or server-only imports. The same component is rendered by the guest
 *   page on the server and by the cabinet's live preview in the browser.
 * - Size everything from the card itself (`container-type: inline-size` and `cqi` units, with a
 *   plain fallback declared first), never from the viewport width. For viewport height use
 *   `var(--screen-h, 100svh)`, which the preview overrides.
 * - Colours and faces only through the `--inv-*` custom properties set by TemplateScope.
 * - Names go through `lib/fit.ts`: they must survive 25+ characters, double surnames and a
 *   single letter.
 * - All text is plain text from CardData; never inject couple data as markup.
 * - Ornaments are decorative (`aria-hidden`); a photo needs alternative text.
 */
import type { Locale } from '@wp/config/locales';
import type { MediaSlot, SiteImage, TemplateKey, ThemeTokens } from '@wp/core/contracts/site';
import type { Palette } from '@wp/core/site/templates';
import type { ReactNode } from 'react';

export interface CardEvent {
  title: string;
  time: string;
  venue: string | null;
  /** "13 червня", only when it is not the wedding day. */
  day: string | null;
}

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
  /** "12 червня 2027", for screen readers and written-out dates. */
  dateText: string;
  city: string | null;
  venue: string | null;
  /** First event the reader is invited to. */
  firstEvent: { title: string; time: string } | null;
  /** The reader's events in order; a timetable layout lists them. */
  events: readonly CardEvent[];
  /** Salutation of a written layout, and whom it addresses. */
  salutation: string;
  addressees: string;
  /** How many of the household are named, or null when nobody in particular is reading. */
  seats: number | null;
  /** Captions of a layout that sets its facts out as fields. */
  labels: Record<'guest' | 'place' | 'city' | 'start' | 'seats', string>;
  /** One guest with the built-in wording: the name comes first and the salutation under it. */
  solo: boolean;
  /** The reader is one person, so the page does not label their name. */
  single: boolean;
  /** Pictures by slot; layouts without a slot ignore it. */
  photos?: Partial<Record<MediaSlot, SiteImage>>;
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
  /** Default colourway. */
  tokens: ThemeTokens;
  palettes: readonly Palette[];
  /** Id from FONT_PAIRS used by default. */
  fontPair: number;
  /** Pairs whose CSS the template imports, so an override may choose them. */
  fontPairs: readonly number[];
  /** Picture slots the layout can show. */
  slots: readonly MediaSlot[];
  /** Desktop composition: a card beside the details, filling half the screen, or above them. */
  layout: 'beside' | 'split' | 'banner';
  /** Sets everything under the card in the template's own manner. */
  pageClass: string | undefined;
  Card: (props: CardProps) => ReactNode;
}
