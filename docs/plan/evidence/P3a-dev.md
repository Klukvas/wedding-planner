# P3a: templates, wedding site, invitation editor, design helper

Web paths are under `apps/web/src` unless stated.

## Server

| Route | What it does |
|---|---|
| `GET/PATCH /weddings/{id}/site` | Editor state; partial update guarded by `version` (`stale_version` on conflict) |
| `PUT /weddings/{id}/site/publication` | Publishes or hides the wedding site |
| `POST /weddings/{id}/site/media` | Photo upload into a named slot or the gallery |
| `GET /weddings/{id}/site/media/{file}/{name}` | Owner's copy of a picture |
| `GET /guest/{publicId}/media/{file}/{name}` | Guest's copy; needs the guest session |
| `GET /weddings/{id}/ai`, `GET .../ai/generations/{gid}` | Quota, spend and results |
| `POST /weddings/{id}/ai/design`, `POST .../ai/image` | Queued in `ai`; quota reserved first |

Guest and public DTOs carry an optional `site`. Pictures are re-encoded to AVIF and WebP at 480,
960 and 1600 px with metadata dropped and orientation applied. Gift links are limited to
`send.monobank.ua`, the album to https; the service never handles money.

The design helper allows 3 free and 30 paid generations, returns the reservation on failure,
caches by prompt hash and stops at USD 1.5 per wedding. User text is passed as data; the answer is
validated by schema, contrast is enforced, only listed font pairs pass, and no markup or CSS is
accepted. The local providers are deterministic and labelled as a stub in the editor.

## Web

- Eight templates: olive, evening, poster, lemon, letter, ticket, monogram, photo. The ticket is
  "framed": card stock on a dark surround, so text on the surround takes the paper colour
  (`isFramed` in `packages/core/src/site/theme.ts`).
- One `InvitationBody` serves the guest page, the live preview and "as the guest sees it".
- Site sections: story, dress code, transfer, FAQ, gallery with keyboard and swipe viewer, album,
  gift. The footer, the answer form and the closed page carry the brand from the payload: the
  studio's logo, name and accent (only when the couple chose none and the template's contrast
  rules accept it), "powered by" and the free plan's mark.
- Editor at `/app/w/{id}/invitation`: template, style, texts per language, photos, sections, gift,
  helper; autosave merges a partner's edits item by item (`site/editor/merge.ts`, property tests
  in `apps/web/test/site-merge.test.ts`). A removed picture is kept for 24 hours for tabs that
  still hold it, visible to the cabinet only, then purged by the `retired-pictures` job.
- Link preview per template: names and date only, never photographs.
- Renders: `design/templates/{template}-{phone|desktop}-{uk|uk-long|pl-long|with-photo}.png`,
  2.3 MB in total.

## Checked

In Chromium against a production build:

- Screens of all eight templates, short and very long uk and pl names, 1 and 5 events, with and
  without a photograph; no horizontal overflow.
- axe 4.14: no violations on the eight guest templates, seven editor tabs and the guest preview,
  at 390 and 1440 px.
- Keyboard: envelope, gallery viewer (arrows, Escape, focus returns), FAQ, editor tabs.
- Editor: autosave while typing, merge with a second writer, publish and unpublish, upload and a
  rejected file, rejected gift link, proposals (try, apply, discard), a drawn vignette, preview in
  another language.

## Lighthouse 13.9 (mobile, shared machine)

Simulated throttling, median of runs:

| Page | LCP, s | CLS max |
|---|---|---|
| Olive, first visit with envelope | 1.24 | 0.000 |
| Olive, opened before | 1.25 | 0.000 |
| Photo with hero, envelope (9 runs) | 1.52 (1.51 to 2.71) | 0.000 |
| Photo with hero, opened (9 runs) | 2.30 (1.30 to 2.65) | 0.000 |
| Lemon, long names | 1.25 | 0.001 |
| Poster, long names | 1.25 | 0.002 |
| Letter, long names | 1.10 | 0.011 |
| Ticket | 1.24 | 0.000 |
| Evening | 1.40 | 0.001 |
| Monogram | 1.24 | 0.036 |

The photo page is bimodal in simulation: the higher mode appears when the model counts the web
fonts into the largest paint. With applied throttling (three runs) it gives 1.62 s opened and
1.75 s with the envelope. To be measured again on an idle machine. JS is 172 KB, total up to
464 KB.

Photo with hero after fix round 1 (opened before, 4 CPUs, old and new builds alternated, five runs
each, medians):

| Load average | Before, s | After, s |
|---|---|---|
| 4.6 to 9.2 | 1.61 | 1.69 |
| 8.5 to 12.5 | 1.60 | 1.90 |

Both builds fall into the same two modes (about 1.6 and 2.5 s), so the hero preload shows no
measurable gain here; it stays because it costs nothing on a real connection. All font files are
used on the first screen except Golos 500, which the buttons below the card request; blocking it in
Lighthouse did not move the figure.

## Gaps

- `i18n/messages.ts` gained the `site` and `ai` namespaces.
- Household e-mails and messenger texts use the couple's `shareText` in the household's language,
  for invitations only. An e-mail falls back to the standard wording when that text holds a link.
- A split-screen card taller than the window (very long names) shows its foot only at the end of
  the page.
- The focus ring on a mouse click is fixed for the editor's tabs only (`ui/tabs.tsx` is shared).
- The neutral page shows no photographs, because media is for guests only.
- Not verified: WebKit and real devices, previews as shown by real messengers, real providers.

## Autosave: the state machine (fix round 2)

`site/editor/draft-engine.ts` keeps `server` (last state read) and `local` (what the person made of
it); unsent = their difference. An edit arrives with the state it was made on, so an event from an
outdated screen is merged, not replayed. One tracked request at a time.

| State | Meaning | Status shown |
|---|---|---|
| idle | nothing unsent, nothing in doubt | saved |
| dirty | unsent edits, or a request whose fate is unknown | unsaved |
| saving | a request is out | saving |
| conflict | inside saving: reply said stale or missing, reading and merging | saving |
| offline | last attempt failed for a passing reason | not saved, retry |
| refused | the server will not take some part; the part is held | not saved, retry |
| leaving | page hidden or closing (not a stored state: a flush) | unchanged |

| Event | idle | dirty | saving / conflict | offline | refused |
|---|---|---|---|---|---|
| edit | dirty | dirty | stays; kept in `local`, sent after | dirty | releases the edited part |
| timer, retry | nothing | saving | waits its turn | saving | retry releases all held |
| reply ok | | | adopt; idle or dirty | | |
| reply stale / 404 | | | conflict; merge; send again (4 tries) | | |
| 404 and nobody wrote, or invalid | | | hold that part, send the others | | |
| reply lost or 5xx | | | offline; request marked unconfirmed | | |
| backoff (2 s to 30 s), `online` | | | | confirm, then send | |
| hidden, pagehide | nothing | send at once, keepalive | nothing more can be sent | try | others are sent |
| close or in-app leave | leaves | asks first | asks first | asks first | asks first |
| visible again | read site | read site | waits | confirm | read site |
| upload, publish | runs | saves first | waits | fails with a message | runs |

Confirming a lost request: same version means it never arrived; everything found on the server
means it did; otherwise merge against the old state and then lay what was typed since over it, so
a value taken back is not forgotten.

A photograph's chosen point is one more item of the draft (`focus`, by file id), sent in `PATCH` and
merged whole: two points for one picture are a conflict, a point for a removed picture is dropped.
The point inside a gallery entry is still ignored, so a screen that never saw it cannot undo it.

Merge notices: "conflicts" (both changed it, own kept) and "dropped" (own change could not be kept)
stay until closed; the plain "merged" one also goes after the next save without a partner's change.

The status also says not saved for a half-written question and an invalid gift field.

Tests: `apps/web/test/site-draft.test.ts` (two editors, 400 seeded sessions, limit 20 s). Once with
20000 seeds, and 6000 sessions of 250 steps: no failure.

Limits:

- While a request is out, a closing page cannot send what was typed after it (the version the site
  will have is unknown); the browser's warning covers it.
- A request whose reply was lost and that the server applies only after the editor has read the
  site again is not detected.
- After a lost reply plus a partner's write, a "both changed it" notice can appear needlessly.

Photo quota: the limit is on stored files. Removed photos count until purged; when a new one needs
room, the longest removed are purged early, so only pictures in use can refuse an upload.

## Design findings, round 2 (P3a-P1-qa2)

- Photos carry a focal point (migration `20261224150000_photo_focus`, two nullable columns), set by
  tapping the picture or with arrow keys. Since fix round 3 it is saved by `PATCH .../site`
  (`focus`), with the version bump of any edit; the separate `PUT` endpoint is gone.
- Design items 1 to 9 and the leftovers: see `design/system.md` section 9 and `design/templates/`.
- N3: the studio logo sits on a light plate on dark templates. N4: `/t/<token>` carries the studio
  brand (`PublicTimelineDto.brand`). N5: `/find` and `/t` titles name the studio, the logo shows once.
- Sections tab: a half-typed album link is flagged, survives tab switches, and a partner's link
  shows up.
- Guest pages work from 320px (`body` keeps 360px elsewhere).

Checked on slot 4: axe 0 violations on the eight guest pages, their neutral pages and the editor's
photo picker; 320, 360, 390, 768, 1440x900 and 1920x1080; two editor tabs (a chosen point survives
text and caption saves from a tab that never saw it). Guest scripts, gzip: 172335 to 172285 bytes;
with the answer form 183988 to 183988.

Not covered: WebKit, real devices, a screen reader, load time.

## Fix round 3 (P3a-qa3)

- F1: one crop rule (`components/site/crop.ts`), drawn in CSS with container units; `e2e/crop.spec.ts`
  holds the stylesheet to the function, `apps/web/test/site-crop.test.ts` tries it on random shapes.
  Without container units (old browsers) the point is used as `object-position`, as before.
- F2: see the autosave section above.
- F5: a new template starts with its own colours and faces; a toast says so and brings them back.
- F9: the answer form and its states use the template's tokens (`components/rsvp/paper.module.css`).
- The templates' card layouts changed for short screens (F6) and the ticket stub (F4); renders in
  `design/templates/` are redone.

Checked on slot 1: all eight templates at 360x560, 393x659, 390x844, 768, 1440x900 and 1920x1080
with short and very long names, with and without portrait and landscape photographs; no horizontal
scroll at 320, CLS 0, axe 0 violations on the card, the answer form and the editor's photo and
template tabs; 935 unit and web tests, 488 API tests, 7 browser scenarios (phone steps in WebKit).
Guest scripts, gzip: 172294 bytes before and after; with the answer form 184099 before and after.

Not covered: real devices, a screen reader, load time.

## Fix round 4 (acceptance N1 to N5, the last one)

- N1: the poster's date is one word (`nowrap`) and is capped by the width it has (`--date-room`,
  2.55em for the widest "DD.MM" of the two faces). Other templates: only Лимонна арка wraps at
  320px, a long written date between month and year; left as it is.
- N2: the send bar leaves the bottom edge while anything outside it has `:focus-visible`. CSS only,
  so a message of any height cannot cover a control. Keyboard users reach the button at the end.
- N3: `sheetColors` derives surfaces, tints and text colours from the saved palette; the answer
  page sets them on the server. `apps/api/test/unit/sheet-contrast.test.ts` tries the built-in
  palettes and 8000 random ones. Of the built-in colours only the error colour of Лимонна арка's
  terracotta changed.
- N4: fields and the person pills of the answer form are edged in `--color-control`, 3:1.
- N5: the offer is a notice above the editor's tabs (`site/editor/restore-offer.ts`), no longer a
  toast. It lasts as long as the editor page is open; a reload forgets it.

Checked on slot 1: `e2e/guest-pages.spec.ts` (all 366 dates; Tab and Shift+Tab at 320, 390, 768,
1280 with and without a message; contrast and field edges measured in the eight templates and on
middle-toned papers; the offer). Poster swept from 320 to 1920px in 8px steps at three shapes.
Guest scripts, gzip: 172312 bytes before and after; with the answer form 184099 before, 184090 after.

Not covered: WebKit for the answer form's keyboard order, real devices, a screen reader.

## Fix round 5 (acceptance Q1 to Q5)

- Q1, two causes on the poster: `--room` took the indent as `em` of the parent, and the italic is up
  to 17% wider than the upright widths in `fit-metrics.ts`. The fit now counts the indent in the
  name's own `em` and has widths for the two italics (the preview picture too). Лист and Світлина
  without a photo split at 768px for the same kind of reason: their padding grows from 460px of card
  and the room did not. The signature under the card split long surnames at 320 to 362px on Афіша,
  Лист and Квиток; its size is now capped by the card's width.
- Q2: `mayFade` looks at the ground around an unframed sheet too, with 0.1 to spare for the
  browser's rounding. The property test checks text, muted and accent on `bg`.
- Q3, Q4: the send bar leaves the edge after a key is used in the form and returns when a pointer's
  click is over (`data-keys`), not on `:focus-visible` alone. Choosing from a list by pointer changes
  nothing. Guest scripts did not grow.
- Q5: used or closed, the offer leaves the focus on the chosen template.

Names, line boxes measured in the browser: 338 given names (uk, pl, en) in both positions and 16
full names, eight templates, every font pair, poster and Світлина with photos, widths 320 to 430 and
768, 1024, 1440. Chromium: 981180 layouts with every 10th width before, 2172 breaks; 7456968 layouts
after, none. WebKit with every 3rd width: 2616480, none. Envelope and signature, all eight templates:
1342368, none. A word of dozens of letters is still set smaller, never split.

Checked on slot 1: helper-made and awkward palettes on the invitation, answer, thank-you and replied
pages (480 pages, lowest text contrast 4.501); Tab and Shift+Tab at five sizes in two engines (3080
stops); axe 0 violations on 54 guest and editor pages. Guest scripts, gzip: 172312 bytes and 184090
with the answer form, both as before.

Not covered: real devices, a screen reader; previews with a chosen alternative face (they keep the
default one).

## Fix round 6 (acceptance after round 5: H1, M1, L1 to L4)

- H1: controls the server draws for script-held state stay disabled until the scripts run
  (`components/ui/until-ready.tsx`). The answer form's button says so after 1s, and asks for
  JavaScript where there is none; `autocomplete="off"` against restored values. The same wrapper
  covers the cabinet and studio screens found with held scripts to lose or misreport input.
  Before: the screen showed "not coming" while "coming" was sent. After: the sweep finds no lost or
  misreported field; reload and back agree for the answer form. The claim made here that cabinet
  settings agree after Back was wrong for WebKit: see fix round 7.
- M1: the message wraps anywhere on the thank-you page; so do a companion's name (form, summaries)
  and household names in the hint. Checked from 320px, no sideways scroll.
- L1: names on the envelope, the signature and the answer header are sized by the longest word.
  2652 layouts per engine (Chromium, WebKit): breaks only after a dash or a slash.
- L2: olive and letter drop the grain where the words have no room for it (`mayGrain`, grain tone
  `#a0957c` at 7%). Rendered card, answer, thank-you, replied and closed pages: none below 4.5.
- L3, L4: a scroll brings the bar back when it would cover nothing focused; the e2e step types
  Latin letters and checks the moved bar.

Guest scripts, gzip: invitation 172312 bytes as before, with the answer form 184090 to 184653.

## Fix round 7 (acceptance after round 6: B1 to B4)

- B1: WebKit restores old values by position while it parses a page loaded on Back; React does not
  look. It ignores `autocomplete="off"` on selects and text areas (only the form's own attribute
  covers all), so `UntilReady` sets every control back to the server's value at take-over. The
  studio switcher got the wrapper too. The answer form keeps its `autocomplete="off"`; login,
  sign-up, password and seat finder fields are not controlled and are left alone.
  `e2e/back.spec.ts` (print page, wedding settings) failed without the change and passes with it.
- B2: 15 s after the answer form is drawn and still not ready, the send bar offers a reload: a
  plain link shown by the stylesheet. In headless WebKit a chunk that failed as a preload is not
  requested again by any reload of that tab; other chunks are.
- B3: names and messages wrap anywhere on the thank-you, unsent and closed pages; 320px, both
  engines, no sideways scroll.
- B4: the send list uses the drawn checkbox, so it does not turn pale while it waits.
