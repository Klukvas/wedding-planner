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
