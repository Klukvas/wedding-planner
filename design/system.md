# Design system

Source of truth for direction 1 "Drukarnia" (stationery house). Reference renders: `design/directions/direction-1/`, reference CSS: `design/directions/src/css/d1.css`. Direction 2 lives only in `design/directions/`; switching to it means replacing token values and the layout of a few screens.

Implementation target: semantic tokens in `apps/web/src/styles/tokens.css`. Components never use raw hex values.

## 1. Principles

- Two registers, one family. Guest pages are printed stationery: serif, air, hairlines. The cabinet is a quiet tool: one grotesque, dense rows, tabular numerals.
- Hierarchy comes from type size, space and 1px rules, not from cards and shadows. A container appears only when its content is a separate object (table, guest card, sheet).
- One accent per surface. Burgundy is the primary action, link, nav and focus colour on every product surface, including guest tool pages. Blue (`--color-accent`) marks success, "yes" and selection so it is never read as an action. Vermilion (`--color-guide`) belongs to editor guides only. A studio accent replaces burgundy on links and focus; the studio dark menu derives from that colour, not from product burgundy.
- Light blue-grey grounds and cold neutral text — no cream or beige in the interface. Public marketing pages use pure white between tinted sections. Invitation stock and couples' site themes keep their own colours; they never borrow interface tokens.
- No gradients, glass, coloured shadows, emoji, or rows of identical icon cards. No invented numbers or quotes.

## 2. Colour tokens

| Token | Value | Use |
|---|---|---|
| `--color-bg` | `#EAF1F5` | cabinet and guest tool ground |
| `--color-surface` | `#FFFFFF` | tables, sheets, inputs |
| `--color-surface-sunken` | `#DCE7ED` | segmented track, plan fixtures, mail outer is not this |
| `--color-surface-group` | `#F5F9FB` | table group rows |
| `--color-paper` | `#FFFFFF` | interface panels (invitation stock is per template) |
| `--color-mat` | `#DCE7ED` | neutral mat behind interface previews |
| `--color-canvas` | `#EFF5F8` | editor canvas, dot `#A9BCC6` every 16px |
| `--color-text` | `#1F2326` | primary text |
| `--color-text-secondary` | `#38444A` | body copy, nav items |
| `--color-text-muted` | `#4C595F` | captions, hints, placeholders |
| `--color-text-on-ink` | `#FFFFFF` | text on burgundy fills |
| `--color-line` | `#D2DDE3` | dividers |
| `--color-line-strong` | `#B3C4CD` | decorative rules, secondary button border |
| `--color-control` | `#647A86` | checkbox, radio, empty seat outline (3:1 on every light ground) |
| `--color-accent` | `#2F647D` | done, "yes", selection — never a primary button |
| `--color-accent-soft` | `#D3E4EC` | selected row, success badge |
| `--color-accent-soft-text` | `#1F4A5F` | text on accent-soft |
| `--color-danger` | `#B3261E` | "no", broken rule, destructive |
| `--color-danger-soft` | `#FDE3E3` | error background |
| `--color-warn` | `#74500C` | waiting, not sent |
| `--color-warn-soft` | `#FFE9AD` | warning background (only named warm tint in the interface) |
| `--color-guide` | `#B3471F` | snap lines, distance hints |
| `--color-hero` | `#CFDFE8` | marketing hero ground, link preview ground |
| `--color-rose` | `#F7E6EA` | FAQ band of the page for organisers, current nav plate on dark menu |
| `--color-dark` | `#3A1420` | footer, sidebar, tab bar |
| `--color-on-dark` | `#F6E4E9` | text on dark ground |
| `--color-on-dark-muted` | `#D3B3BD` | muted on dark |

Measured contrast on bg: text 14.2:1; secondary 9.8:1; muted 6.5:1; accent 5.8:1; burgundy 7.4:1; control 3.9:1 (non-text 3:1). On surface and hero the same pairs stay at or above 4.5:1 for text and burgundy links. On `--color-dark`, on-dark text 11.8:1; rose plate with dark text 10.6:1. Mail light: text on paper 14.2:1, button text on burgundy 7.4:1; dark scheme paper `#1F2326`, ink `#F6E4E9`, button `#9A4A62` with white label 4.6:1.

### Public palette

Burgundy, each value named once: `--color-burgundy` `#6D2A3C` (action, link, nav, focus, envelope front), `--color-burgundy-light` `#7F3548` (hover, open flap), `--color-burgundy-mid` `#7A3245` (lower flap), `--color-burgundy-dark` `#571F2F` (active, inside of the envelope).

Components never name a palette; they use roles (`@theme inline`). Default roles are burgundy on every product surface, including `[data-guest]` (guest tools share the blue ground only). `BrandTheme` supplies accent links and focus; `.tone-dark` swaps to rose primary buttons with dark text. `.palette-public` sets white ground on marketing and product sign-in pages. Only `PageShell` and the `(auth)` layout without a studio set `.palette-public`. `.tone-blue` paints the constant `--color-blue` (`#EAF1F5`) and sets `--color-bg` to it on its subtree, so the white public ground never reaches the home hall, questions or the sign-in half; a section rule (`.tone-plain + .tone-plain`) appears only between two white sections.

| Role | Default | Dark tone / studio | Use |
|---|---|---|---|
| `--color-action` | `--color-burgundy` | rose plate or studio accent | primary button |
| `--color-action-hover` | `--color-burgundy-light` | lighter plate / studio hover | primary hover |
| `--color-action-active` | `--color-burgundy-dark` | muted plate / studio active | primary active |
| `--color-link` | `--color-burgundy` | on-dark text or studio accent | text links |
| `--color-nav` | `--color-burgundy` | on-dark text or studio accent | wordmark, language links |
| `--color-focus` | `--color-burgundy` | on-dark text or studio accent | focus ring |

Default studio colour when none is set: `#6D2A3C` (product burgundy), checked in `accent-field.tsx` and `brand/color.ts` against cabinet surfaces. The link preview (`components/landing/og.tsx`) and `icon.svg` keep hex copies of hero, paper, line-strong, text, muted and burgundy; tests pin them to the tokens. Transactional mail (`apps/api/src/mail/layout.ts`) mirrors the same light and dark rows.

Studio brand: the studio supplies `--color-accent`. Accept it only if it reaches 4.5:1 against `--color-surface`; derive `accent-soft` by mixing 12% accent into surface.

## 3. Typography

Cabinet: **Golos Text** 400 / 500 / 600 (`--font-ui`). Chosen for Cyrillic drawn first-class, clear `ґ є ї`, open forms at 12px, and working `tnum`. All counts, dates, times, money and table numbers use `font-variant-numeric: tabular-nums`.
Display in cabinet and guest form: **Cormorant Garamond** 400 / 500 (`--font-display`), only at 19px and above.

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `text-micro` | 11 / 14 | 400 | tab bar labels, tags |
| `text-caption` | 12 / 16 | 400 | table headers, meta |
| `text-small` | 13 / 18 | 400 | table cells, chips, secondary lines |
| `text-body` | 14 / 20 | 400 | cabinet default |
| `text-body-touch` | 15 / 22 | 400 | guest form, titles of list rows |
| `text-input` | 16 / 22 | 400 | textarea and inputs on touch (prevents iOS zoom) |
| `display-s` | 24 / 28 | 400 serif | section headings |
| `display-m` | 26 / 30 | 500 serif | form section headings |
| `display-l` | 40 / 44 | 400 serif | page titles |
| `display-xl` | 56 / 60 (36 / 40 under 900px) | 400 serif | home countdown |
| `marketing-h1` | 76 / 74 (48 / 48 mobile) | 400 serif | landing hero |
| `marketing-h2` | 48 / 52 (36 / 40 mobile) | 400 serif | landing sections |

Weights: 500 for emphasis in UI, 600 only for panel counters. No bold serif. Letter spacing 0, except small caps lines on stationery (+0.14 to +0.22em).

## 4. Spacing, shape, depth, layout

- Spacing (4px base): `4 8 12 16 20 24 32 40 48 56 64 88 112`. Hairline offsets of 1 to 2px are the only exception.
- Radius: `--radius-xs 3px` (checkbox, tag), `--radius-s 4px` (badge), `--radius-m 6px` (button, field, row), `--radius-l 8px` (card, floating toolbar, segmented track), `--radius-sheet 16px` (top corners), pill 18/22px for filter chips. Invitation paper has radius 0.
- Borders: 1px. A 2px border only for the current checklist mark.
- Elevation: `--shadow-none` by default. `--shadow-lift` and `--shadow-sheet` use neutral `rgb(31 31 31 / …)` only.
- Paper grain: invitations keep template stock and optional grain via `--inv-paper` / `--inv-grain`. The sign-in `StationeryCard` uses fixed cream `#FAF7EF` with grain on `.paper` only; interface `.mat` is flat neutral.
- Not ready: a control the server drew for a form that keeps its values in script state stays disabled until the scripts run (`components/ui/until-ready.tsx`). It keeps its look (no dimming, `cursor: progress`); nothing moves when it becomes ready.
- Breakpoints: mobile under 900px; narrow desktop 900 to 1279 (secondary table columns and toolbar labels drop); full from 1280. Verified widths: 320, 360, 768, 1024, 1440; guest pages also 1920. No page sets a minimum width: at 320 (WCAG 1.4.10) the page never scrolls sideways; only tab rows, the template shelf and two-dimensional content do, inside their own area.
- Cabinet frame: sidebar 232px, content padding 32/40 (20/16 mobile), bottom tab bar 64px. Editor: top bar 56, context bar 48, guest panel 264px.
- Touch targets: 44x44px minimum under 900px. Small glyphs (checkbox, seat) get a 44px hit area through the wrapping label or hit shape.
- Focus: `outline: 2px solid` the `--color-focus` role (burgundy by default, 7.4:1 on bg; on-dark text inside `.tone-dark`; studio accent under `BrandTheme`), `outline-offset: 2px` on `:focus-visible`, on every interactive element including plan objects.
- Icons: lucide only, stroke 1.5, sizes 14 (inline status), 16 (buttons), 18 (nav, toolbar), 20 (mobile bars). Icon-only controls carry `aria-label`.

## 5. Motion

| Token | Spring (mass 1) | CSS fallback | Use |
|---|---|---|---|
| `spring-press` | stiffness 600, damping 44 | 200ms `cubic-bezier(.2,.8,.2,1)` | press, toggle, checkbox, seat drop |
| `spring-standard` | stiffness 420, damping 39 | 260ms same curve | popover, tabs indicator, row reorder, toast |
| `spring-sheet` | stiffness 320, damping 34 | 340ms same curve | bottom sheet, dialog, envelope opening |

Animate only `transform` and `opacity`. Lists do not stagger. Under `prefers-reduced-motion` replace movement with a 120ms opacity change; the envelope opens instantly.

## 6. Components

Every component defines default, hover, focus-visible, active, disabled and, where it applies, loading, invalid and empty.

### Button
Anatomy: optional 16px icon, label, gap 8. Heights: `xs` 28 (desktop inline only), `sm` 32 (toolbars), `md` 40, `lg` 48; guest primary 52. Under 900px every size has a 44px hit height. Radius 6, weight 500, no wrap.
- `primary`: `--color-action` fill, on-ink text. One per view. Burgundy everywhere in the product (hover burgundy-light, active burgundy-dark); rose plate with dark text inside `.tone-dark`; studio accent when `BrandTheme` is set.
- `secondary`: surface fill, line-strong border. Hover sunken.
- `quiet`: no border, secondary text. Hover sunken.
- `destructive`: danger text with line-strong border; danger fill only inside a confirmation dialog.
- Disabled: 45% opacity, `not-allowed`, keep the reason visible next to it. Loading: label stays, 16px ring replaces the icon, width does not change, `aria-busy`.

### Field
Label above (13px, secondary), control 44px (40 desktop cabinet), surface fill, 1px line-strong, radius 6, padding 0 12. Hint below in muted. Invalid: danger border, message below that says what to do, linked with `aria-describedby`. Never placeholder-only labels, except search with a leading icon and `aria-label`.

### Select
Field with a 16px chevron on the right. Desktop: popover list, rows 32px, checkmark on the current value. Mobile: native select or bottom sheet with 48px rows. Empty value in muted text. Full keyboard support.

### Checkbox and segmented control
Checkbox: 16px (20px in guest form), radius 3, control border; checked is ink fill with 14px check. The whole label row is clickable, min 44px on touch. Consent is never pre-checked.
Segmented: sunken track, 2px inset, radius 8; selected segment surface with 1px ring, or burgundy / accent-soft when the meaning is an action vs a success state. In the RSVP form the selected answer uses the template's ink or accent, segments are 84x44 or larger, radio semantics. No answer means neither side is selected.
Stepper: bordered 32px group, minus, tabular value, plus.

### Tabs and filter chips
Tabs: text with count, 44px high, 2px ink underline on current, 1px rule under the row. Arrow keys move. Under 900px tabs share the width; if they cannot fit, the row scrolls.
Chips: pill 36px (44 touch), line-strong border; active is ink fill. Chips filter, tabs switch scope.

### Badge and tag
Badge: 12px, padding 2 8, radius 4; neutral, ok, warn. Always a word, never colour alone. Tag: outlined 11px next to a name for age group or "+1".
Response status: icon plus word (check "Буде", cross "Не буде", clock "Чекаємо", minus "Не запрошені").

### Table
Surface with 1px border. Header 36px, muted 12px, line-strong rule. Rows 32px desktop, cells padding 0 12, numbers right-aligned. Household is a group row (36px, group fill) with checkbox, name, group and link badge; its guests follow with hairlines. Sticky header. Selection shows a bar above the table with count and actions. Sort by header button with arrow and `aria-sort`. Below 900px the table becomes guest cards. Loading: skeleton rows of the same height.

### Guest card (mobile)
Radius 8, border line, padding 4 16 8. Header 56px: household, group, link badge, 44px overflow button. Each guest: name with tags, status on the right, meal and table on a second muted line.

### Sheet
Bottom-anchored, top radius 16, grab handle 36x4, header with serif 24 title and 44px close. Heights: content, half, full. Drag down or Esc closes; focus trapped; background inert except in seating tap mode, where the plan stays visible and tappable.

### Dialog
Centred, max width 440, surface, radius 8, lift shadow, scrim `rgb(34 32 28 / .4)`. Serif 24 title, body 14, actions right-aligned (stacked on mobile, primary on top). Used for destructive or irreversible actions; the confirm label names the action ("Видалити гостя").

### Toast
Ink fill, on-ink text, radius 6, lift shadow, max 360px; bottom-right on desktop, above the tab bar on mobile. The sentence, then the optional action ("Скасувати") on its own line under it, never beside it. 5s, pauses on hover and focus; errors stay until closed. An action that cannot be had elsewhere does not go in a toast: it is a notice in the page's flow that stays until used, closed or out of date. `role="status"`, errors `role="alert"`. Co-editing conflict: "Стіл 7 оновлено партнером".

### Editor toolbar
Top bar: back, hall name in serif, event select, save state; centre tool group (select, hand, table shapes, fixtures, label | snap, grid | undo, redo); right versions, print, autoseat. Tool button 36px (44 touch), active is sunken fill, tooltip with shortcut. Context bar below shows properties of the selection: shape, seats, size, then copy, rotate, lock, delete.

### Floor plan
Wall: 2px ink on `#FBFBFB`. Table: `#FFFFFF`, 1px `#888888`. Occupied seat: ink disc; free: ring in control; declined: dashed danger ring and struck name. Names 10px at 100% set radially inside round tables; hidden below 50% zoom. Table number in serif, occupancy 8px below it. Selection: accent box, 8 square handles 8px, rotation handle, dark size chip. Snap guide: dashed guide colour with distance chip. Broken rule: danger rings joined by a dashed arc, plus a text entry in the panel.

### Navigation
Sidebar item 36px, icon 18, selected is surface fill with 1px ring. Mobile tab bar: five items, icon 20 and 11px label.

### Empty state
Left-aligned inside the region it replaces: serif 24 sentence, one muted line saying what to do, one primary action, one quiet alternative. Optional small olive sprig on couple screens. Example: "Тут з'являться гості" / "Додайте родину вручну або перенесіть список із таблиці." / "Додати родину", "Імпортувати".

### Meter
3px line, accent for yes, guide colour for no, remainder in line. The numbers are always written next to it.

## 7. Copy

Ukrainian, Polish and English from dictionaries. Short, warm, no exclamation marks, no officialese. Errors say what to do. Use `’` for the apostrophe and non-breaking spaces between a number and its unit or month.

### Money

One formatter, `formatMoney` in `packages/core/src/money.ts`, for screens, e-mails and documents; never `Intl`. Minor units only when there are any, always two digits. Spaces are non-breaking.

| | UAH | PLN | EUR | USD | grouping |
|---|---|---|---|---|---|
| uk | 999 ₴ | 999 zł | 999 € | 999 $ | 1 000 |
| pl | 999 UAH | 999 zł | 999 € | 999 USD | 1000, 12 500 |
| en | UAH 999 | PLN 999 | €999 | $999 | 1,000 |

Polish and English write a foreign currency they have no customary sign for by its code.

### Forms of address (Polish)

The couple's cabinet speaks to the couple as "Wy" ("Dodajcie", "Wasz"); the studio cabinet and everything about one account (sign-in, password, invitations to one person) as "Ty". Button and menu commands stay in the short singular ("Dodaj"). The event in the product is "wesele"; "ślub" is the ceremony and the wording of invitations.

## 8. Fonts

Self-hosted woff2 only, subsets `latin`, `latin-ext`, `cyrillic`, `cyrillic-ext` from `@fontsource/*` (OFL). All families below were checked file by file for `ąćęłńóśźż ĄĆĘŁŃÓŚŹŻ ґєії ҐЄІЇ ’` in every listed style. The whitelist test in `config/fonts.ts` must repeat the check on the committed files.

Cabinet: Golos Text 400, 500, 600.

| # | Display | Text | Character | Styles checked |
|---|---|---|---|---|
| 1 | Cormorant Garamond | EB Garamond | classic serif | 400, 400i, 500 / 400, 400i |
| 2 | Oranienbaum | Spectral | high-contrast display | 400 / 300, 300i |
| 3 | Noto Serif Display | Onest | editorial poster | 300, 300i / 400, 500, 600 |
| 4 | Yeseva One | Noto Serif Display | soft display | 400 / 300, 300i |
| 5 | Marck Script | Literata | pen script | 400 / 400, 400i |
| 6 | Great Vibes | EB Garamond | formal script | 400 / 400 |
| 7 | Bad Script | Vollkorn | thin handwriting | 400 / 400, 400i |
| 8 | Caveat | Piazzolla | casual hand | 500 / 400, 400i |
| 9 | Playfair Display | Source Serif 4 | didone | 400, 400i / 400 |
| 10 | Forum | Lora | roman capitals | 400 / 400, 400i |
| 11 | Tenor Sans | Old Standard TT | quiet modern | 400 / 400, 400i |
| 12 | Poiret One | Alegreya | art deco, large sizes only | 400 / 400 |

Rejected because glyphs are missing: Bodoni Moda, Libre Caslon Text, Instrument Sans, Jost (no Ukrainian), Prata (no Polish).

Script faces are for names and short headings only, never below 28px, never in capitals, never for dates or addresses.

## 9. Invitation templates

A template is a layout component plus a token set: `bg, paper, ink, ink-muted, accent, rule, font-display, font-text, ornament, photo slots`. Couple data is plain text. All layouts must survive names of 25+ characters: names break only at spaces and hyphens, and the display size shrinks until the longest word fits, its indent and, in a slanted face, its wider letters counted (see `apps/web/src/lib/fit.ts`). Under the card, names set large are capped by the screen's width for the same reason; so are the names on the envelope, in the signature and at the head of the answer form (`partnersStyle`).

| # | Name | bg / ink / accent | Fonts | Layout | Ornament |
|---|---|---|---|---|---|
| 1 | Оливка | `#FAF7EF` / `#22201C` / `#47573B` | pair 1 | centred card, double hairline frame, vertical axis, programme beside (desktop) or under it | engraved olive branch, small sprig at foot |
| 2 | Вечірній кмин | `#1D2731` / `#EDE6D4` / `#CBBF9F` | pair 2 | asymmetric: drawing bleeds off the top right, names flush left at the bottom, stacked numeric date | wild carrot umbel |
| 3 | Афіша | `#EDEBE3` / `#142019` / `#A23A1F` | pair 3 | ruled poster grid, date cells on top, offset giant names, solid brick date block | type only |
| 4 | Лимонна арка | `#173428` / `#EFEAD6` / `#EAD68C` | pair 4 | full-height double-line arch, ornament hangs from the crown, names centred below | citrus branch with stippled fruit |
| 5 | Лист | `#F6F1E6` / `#2B2A33` / `#7A3E4A` | pair 5 | a written letter: single narrow column, left margin rule, date top right, greeting by name, signatures at the end | ruled margin, hand signature |
| 6 | Квиток | `#F2E8D8` / `#26221E` / `#1F4E5F` | pair 11 | horizontal ticket (vertical on phone): the pair and the date on the main part; guest, place, start and number of seats on the tear-off stub | perforation line, half-moon notches |
| 7 | Монограма | `#EFEDF0` / `#27222B` / `#5B4A6B` | pair 9 | two huge initials fill the sheet as blind emboss tone `#DCD8E0`, small text blocks pinned to the four corners | initials only |
| 8 | Світлина | `#FBFAF7` / `#1E1E1C` / `#8A4B2D` | pair 10 | photo slot takes the upper 62% edge to edge, caption band below with names overlapping the seam on a solid plate; without a photo the slot holds a flat accent field | none |

All eight are built; `design/templates/` shows each one. Scripts (pairs 6 to 8) are offered as name-face alternatives inside templates 1, 2 and 5.

### The page around the card

The card is the first screen. From 900px the page takes one of three layouts: `beside` (the card stays put on the left, 880px high at most, the rest scrolls), `split` (the card is a full column) and `banner` (the card is a wide sheet above the rest). Templates 1, 4 and 5 are beside; 2, 3, 7 and 8 split; 6 banner. From 768px the ticket lies horizontally, the stub to its right; from 900px of card the two names run across the main part with the line above them and the date along its foot.

Below the card each template keeps its own voice. The lower half alone must tell them apart.

| Template | Headings and dividers | Programme |
|---|---|---|
| Оливка | centred, short double rule between blocks, engraved inner rule | one vertical axis joins the hours |
| Вечірній кмин | very large, flush left | hours stacked large, as the card's date |
| Афіша | ruled poster grid, every block a cell | table with roman act numbers; links are cells too |
| Лимонна арка | centred, pill buttons | garden menu inside a second arch |
| Лист | handwritten headings, the card's margin rule continues | hours noted in the margin, signed at the end |
| Квиток | a second sheet of the ticket, torn along perforations | timetable |

The ticket prints each fact once. Its stub names the guests of the household, the venue and city, the hour of the first event and how many seats are theirs; for a visitor without a link it carries the couple's initials instead. The full programme belongs to the sheet under it.
| Монограма | small capitals signed with the two initials | hour and words in opposite corners, mirrored from event to event |
| Світлина | accent tabs, edge-to-edge tinted bands, the answer on an accent field | large accent hours, magazine captions |

Rules for every template:

- No boxes inside boxes. The answer block takes the alignment and controls of its template.
- One calendar action per event ("add to calendar") that opens the choices; opening one closes the others.
- A guest invited alone is addressed by name, without a label above it.
- Galleries of 1 to 7 pictures leave no holes: an odd picture spans the row; a single one stands upright.
- Every page works from 320px.
- The answer form, the thank-you and the replied states are written on the template's paper in its ink and accent, the couple's names in its name face. Fields stay plain and in the reading face; dark papers bring their own danger and warning colours. The product's roles never reach it: `.sheet` sets every `--palette-*` from the card (action, hover and active in ink, links and focus in accent, the current item on the soft accent), so no burgundy is drawn on a couple's paper.
- Colours that depend on the paper are computed, not written into a stylesheet (`sheetColors`, `tintOf` and `mayFade` in `packages/core/src/site/theme.ts`): text reaches 4.5:1 on the paper, on the ground around a sheet without a frame, and on the surfaces and tints it lies on, a field's edge 3:1. A tint that would break this turns away from the ink, and words are faded only where the ink has room for it.
- The answer form's send bar is sticky for touch and mouse. Once a key is used in the form it returns to the end of the page, so it never covers what the keyboard reaches; a pointer's finished click brings it back. It does not move while it holds the focus, under a press, or because a list was used with a pointer. It also returns on a scroll after which it would cover nothing focused.
- Until the answer form is ready its send button says that it is loading (after one second, so a fast connection sees no change); without JavaScript it says to turn it on.
- A date never breaks inside. Where the column is narrow the poster's large date is set smaller.
- A new template starts with its own colours and faces. When that removes a choice the couple had made, the editor says so and offers to bring it back. The offer stays while other templates are tried, and ends when it is used or closed or colours are chosen anew. Used or closed, it leaves the focus on the chosen template.

### Photographs

Each photo has one point that the couple may move (`focus`). Until then it is the upper third of an upright picture and the middle of a lying one. Every crop scales the picture to cover its frame and brings the point to the middle of what can be seen, stopping where an edge would show (`components/site/crop.ts`, drawn by `crop.css` without a script). What lies over the picture does not count as seen: the name plate of Світлина takes 56px off its foot, and where the point is too low to clear it (below 0.6 of the height) the plate starts under the picture instead. A point is an edit like any other: saved with the draft, retried, shown in the status.

On a lying screen Афіша gives the portrait a column of its own, wider for a picture that is wider than tall. A photo under 600px on its shorter side is accepted with a warning that it will look blurred.

A template that shows a photo also has a layout without one, set in type; it must not look like a picture failed to load.

### Long names and short screens

Names shrink or rewrap before anything else moves. A name over 24 characters takes less of the screen's height per line than a short one. Names and date stay on the first screen at 390x844, 1440x900, and in what a phone's browser bars leave: 393x659 and 360x560. On short screens the space around the drawings, frames and photographs gives way first, in proportion to the height.

In the envelope, two names over 33 letters together are set smaller, so the pocket does not cover them.

Drawings are generated vector line art (`src/lib/botanical.mjs`): stroke 0.9 to 1px non-scaling, hairlines 0.5px, single colour token, deterministic by seed.
