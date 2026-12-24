# P1: guest side and invitation templates

All paths are under `apps/web/src` unless stated.

## Routes

| Route | What it does |
|---|---|
| `/i/{token}` | Exchanges the link, sets the cookies, 303 to `/g/{publicId}`. Never logs the path |
| `/g/status/{revoked,unknown,busy,unavailable}` | Calm failure pages without data |
| `/g/{publicId}` | Neutral page without a cookie, personal invitation with one; `closed` once archived |
| `/g/{publicId}/rsvp` | Reply form, thank-you state, closed state, withdrawal of consent |
| `/g/{publicId}/opengraph-image` | 1200x630 link preview: names and date only |
| `/g/{publicId}/calendar/{eventId}` | ICS of an invited event |
| `/g/{publicId}/language/{locale}` | Language switch without script |

`?template=<key>` on `/g/{publicId}` previews a template when `UI_GALLERY=on`.

## Template contract (six more to come)

`templates/types.ts` is the contract and lists the rules. Steps: folder with `card.tsx` and a CSS
module, `index.ts` exporting an `InvitationTemplate` and importing its font CSS, entry in
`templates/registry.ts`, name in `invitation.templates.<key>` (three dictionaries), display face in
`lib/fit-metrics.generate.mjs` (then
`CHROMIUM_PATH=/opt/pw-browsers/chromium node apps/web/src/lib/fit-metrics.generate.mjs`).

- `layout`: `beside` (card next to the details on wide screens) or `split` (card fills half).
- `TemplateScope` provides `--inv-*` colours and faces; `TemplatePreview` renders the same card
  scaled, for the cabinet gallery.
- `resolveTheme` keeps overrides at AA contrast: it shifts a colour, or refuses the whole set.
- Keep background images small (tile 100 px or less): a larger `url()` tile, even on a
  pseudo-element, is counted as the largest contentful paint.
- Link preview: `templates/og/image.tsx` draws olive or umbel art by `layout`. It needs WOFF files
  in `templates/og/fonts`; a new display face has to be added to `FACES` there, else it borrows
  Cormorant Garamond.
- Site data types: `packages/core/src/contracts/site.ts`.

## API gaps (API not edited)

1. No template, theme or texts in `GuestViewDto` or `PublicWeddingDto`. The web already reads an
   optional `site` field (`guestSiteSchema`); until it is sent, every wedding renders as Olive.
2. No contact of the couple: after the deadline the text is generic, or `site.content.contactLine`.
3. A companion already saved cannot be removed by the household, only marked as not coming.
4. No transfer or lodging description (pick-up time and place), gift details, story, FAQ, photos,
   branding or watermark flag.

## Changes outside the owned paths

- `i18n/messages.ts`: `rsvp` added to the namespaces (a test requires every message file there).
- `apps/web/test/guest.test.ts`: contrast, name fitting, ICS, consent and three-way merge.

## Checks

Chromium with a phone viewport and the Telegram iOS user agent against production builds (slot 5):
link exchange, envelope once per household, reduced motion, ICS in UTC, language switch, copying the
personal link, reply with dishes, consent and withdrawal, edit, conflict from a second device,
offline and retry with the same idempotency key, companion, closed after the deadline, failure
pages, keyboard. axe 4.14: no violations at 390 and 1440. Screens at 360, 390, 768 and 1440.

## Lighthouse 13.9 (mobile, simulated, production build, three runs each)

Taken on a shared machine with load average 9 to 13, so blocking time is not meaningful.

| Page | LCP median (runs), s | CLS max | JS / total, KB |
|---|---|---|---|
| Invitation, first visit with envelope | 1.16 (1.12, 3.08, 1.16) | 0.000 | 170 / 408 |
| Invitation, opened before | 1.12 (1.12, 1.02, 1.21) | 0.001 | 170 / 407 |
| Invitation, Evening | 1.33 (1.13, 1.33, 1.36) | 0.000 | 170 / 409 |
| Reply form | 1.15 (1.17, 1.13, 1.15) | 0.000 | 182 / 306 |
| Neutral page | 0.96 (0.96, 0.81, 2.97) | 0.000 | 170 / 343 |

Two runs of fifteen were near 3 s. The likely cause is the simulation charging fonts and scripts
when the largest text repaints after a font arrives; to be measured again on an idle machine.
With fonts delayed by 1.2 s the largest layout shift was 0.046 (very long names at 412 px); one
earlier run of the neutral page reported 0.055.

## Not verified

- WebKit and real devices (only Chromium is installed): in-app browsers, keyboard over the sticky
  footer, `ClipboardItem` path in Safari.
- Printing a card, photo slots (no template uses them), theme overrides end to end (API gap 1).
- Link preview as shown by real messengers.
- A person timing the reply for a family of four (the form needs one tap per event plus dishes).
