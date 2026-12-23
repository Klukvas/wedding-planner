# Templates, wedding site, helper: acceptance after round 3

Verdict: FAIL on N1. Tested at e163a88, slot 1, production build. Three fix rounds are used, so the package is blocked and the findings below stay open.

F1 to F10 are fixed, checked live. 33 random two-tab runs with 122 focal point edits, offline, close and 8 template undos lost nothing.

- N1 Medium, blocks a release. Poster with a photo, second font pair, 1024x768 (tablet in landscape): the date breaks, "08.0 / 8". Six dates break there, 19 at 960x600. At 1280x720, 1366x768, 1440x900 and 1920x1080 it holds. Remedy: `white-space: nowrap` on `.big` in `templates/poster/card.module.css` and a slightly smaller size.
- N2 Medium. Answer form, Tab key: focused controls sit behind the sticky submit bar (3 at 390, 6 at 320, 4 at 1280). Remedy: `scroll-padding-bottom`.
- N3 Medium. Mid-dark paper such as #5a6b58 on evening or lemon: error text 2.5:1, other text 3.5 to 4.2:1. The style panel cannot set it, the helper's `safeTokens` lets it through. Lemon's third built-in palette gives 4.17:1 on errors. Remedy: derive error colours with `readable()` against `--color-surface`.
- N4 Low. Field borders 1.6 to 2.2:1 in seven templates. Remedy: `--color-control`.
- N5 Low. The restore toast after a template change lasts 5.5 s, then the couple's own colours are gone. Remedy: keep it until closed.

Acceptance: eight distinct templates with long names, site sections, own events only, languages, own accents, answer pages, helper on the stub, reduced motion: pass. AA contrast: fail (N3). Keyboard in the answer form: fail (N2).

Not covered: Lighthouse, real devices, screen reader, real providers.

# Acceptance after round 4

Verdict: FAIL on Q1. Tested at 2c02ef3. N1 (864 layouts, 366 dates, two engines), N2, N4 and N5 fixed; N3 fixed on the answer, thanks and closed pages. The unselected answer pill on dark templates is not an AA failure (text 7.2 to 7.9:1). The round the owner allowed is used.

- Q1 High, blocks a release. Poster without a photo, phones 320 to 430, both engines: the second name splits ("Дмитр/о", "Наталі/я"), 40 of 120 common couples at 390. Older than round 4. Cause: `--room` in `templates/poster/card.module.css:34` subtracts `0.55em`, which inside `font-size` is the parent's size, not the name's. Remedy: count the indent and the connector in the fitted width; test second names. With a photo the names hold.
- Q2 Medium. Helper palettes whose `bg` differs from `paper`: "Pl/En" 3.0 to 3.9:1, link warning 3.4 to 4.2:1. `mayFade` in `packages/core/src/site/theme.ts` checks `paper` instead of `bg` when unframed.
- Q3 Low. Choosing in a select hides the send bar until the next tap.
- Q4 Low. After typing, a click on the button's last 20 px is lost.
- Q5 Low. Restore or close of the notice drops focus to the page body.

Not checked: F6 at 393x659, F8, real devices, screen reader.

# Acceptance after round 5

Verdict: FAIL on H1, an older defect of the answer form. Tested at 8af3cb6. Q1 to Q5 fixed (about 76,000 layouts in Chromium and 27,000 in WebKit with the tester's own names); the seat finder keeps an early name in both engines; e2e of guest pages, couple and crop 9 of 9. The round the owner allowed is used.

- H1 High, blocks a release. `components/rsvp/rsvp-form.tsx:430`: what a guest changes before the scripts load never reaches the form. Saved "attending", tap "not attending" early and again later, send: the screen shows "not attending", "attending" is saved. Typed messages, ages and checkboxes are lost too, and an early press on send reloads the page. Both engines. Exposure on a first visit straight to the form: about 2 s on slow 4G, 7 s on slow 3G with a slow processor. Remedy: keep fields and button inert until `useHydrated()`, or read the values on mount; a test that holds the scripts back.
- M1 Medium. `rsvp-form.tsx:351`: a long link in the message makes the thank-you page 540 px wide on a 360 px screen.
- L1 Low. Surnames of 16 letters and more, or 14 capitals, still split on the envelope, the Letter signature and the Olive answer header, on narrow phones.
- L2 Low. Paper grain lowers contrast to 4.37 with helper palettes on Olive and Letter; the check reads flat colours only.
- L3 Low. After typing, the send bar stays at the end of the form until the next tap.
- L4 Low. The e2e step "after typing" uses Cyrillic, which fires no `keyup` in Playwright, so it does not test the moved bar.

Not checked: real devices, on-screen keyboards, screen reader, N1 to N5 as a separate pass, preview images with alternative fonts.

# Acceptance after round 6

Verdict: PASS at 0aa1205, Chromium and WebKit. H1 fixed: 100 storms of taps through the moment of take-over, no mismatch between the screen and the request; reload and back agree. 38 other routes work as before the change. M1, L1 (17,340 layouts, no split), L2, L3 and L4 pass. e2e 14 of 14.

The round the owner allowed is used; these stay open:

- B1 Medium, older than this round. WebKit restores old values on browser Back after a full page load, and React does not know: on the print page the screen shows A4 and allergies on, the request has A3 and allergies off, so the kitchen file lacks them (3 of 4 tries). Also the source choice of the guest import and the languages in the wedding settings. `ui/radio-group.tsx:45`, `ui/checkbox.tsx:43`, `ui/segmented.tsx:50`. Remedy: `autoComplete="off"` there and a WebKit back test. The claim in P3a-dev.md that settings agree after Back is wrong.
- B2 Low. If a script file fails to load, the answer form says "still loading" for ever. Remedy: offer a reload after about 15 s.
- B3 Low. A first name of 40 unbroken letters with transfer ticked widens the thank-you page (`rsvp-form.tsx:323`).
- B4 Cosmetic. Household checkboxes on the send page are pale until ready.
- axe, only while loading: a scroll area without keyboard access on guests and timeline.

Not checked: real devices and keyboards, screen reader, unsubscribe page, read-only roles, dialogs in WebKit beyond e2e.

# Acceptance after round 7

Verdict: PASS at b0683a8, WebKit and Chromium, no new defect. B1: about 730 runs over 30 routes (reload, Back, Forward), no mismatch between the screen and the state; 16 real kitchen files, the allergy is in all 8 made with it and in none of the other 8. B2, B3 and B4 pass. e2e 16 of 16, axe 40 runs without findings.

- Known limit, Low: in headless WebKit 1 of 11 scripts, once failed, stays failed after the reload link; a new tab works. Real Safari unknown. A hint to open the link again would help (`rsvp-form.tsx`, `stuck`).

Not checked: back/forward cache (never triggered), real Safari and devices, password managers, screen reader, the send request after Back, unsubscribe page, seating dialogs.
