# End-to-end paths

Branch `feat/e2e`, on top of `feat/initial-build` with the billing screens. Run with
`WP_SLOT=3 pnpm e2e`; see the README section for options.

## How it runs

- `scripts/e2e.mjs` builds or reuses the production build, recreates `wedding_<slot>_e2e`, flushes
  Redis db `<slot>`, starts API, worker and web, and stops what it started.
- Phone steps run in real WebKit with the iPhone 15 profile: `playwright-core run-server` inside
  `mcr.microsoft.com/playwright:v1.63.0-noble` with host networking. Nothing is installed on the
  host. If the container cannot start, Chromium with the same profile stands in and the run says so.
- Desktop steps run in the host's Chromium at 1440 x 900.
- Each client sends its own `x-forwarded-for`, standing in for the reverse proxy, so per-address
  limits do not add up across a run.
- No retries, no fixed sleeps, traces off. Every spec makes its own accounts and wedding.

## Coverage

| Item | Spec | Browser |
| --- | --- | --- |
| Registration, wedding with 3 events, dishes | couple | WebKit phone |
| 150 guests by CSV | couple | WebKit phone |
| Invitation from a template and by the design helper (fake), publishing | couple | WebKit phone |
| Telegram link (the `t.me/share` page is stubbed), guest's answer with dish and allergy with consent | couple | WebKit phone |
| Free limits (5 tables, no PDF), buying Full on the billing screens | couple | WebKit phone, desktop |
| 18 tables; two rules; autoseat, rules verified | couple | desktop; phone; desktop |
| PDF package: page count, sizes, sections, all 150 names, dish and allergy | couple | WebKit phone |
| Find my table | couple | WebKit phone |
| Family of 5 with a child plus a companion, 2 of 3 events, change | household | WebKit phone |
| After the deadline (also a form left open), revoked link | household | WebKit phone |
| uk / pl / en, Telegram iOS user agent | household, couple | WebKit phone |
| Studio registration, no weddings without a subscription, Brand bought on the screens | studio | desktop |
| Logo and colour, hall template, two weddings, invited couple | studio | desktop |
| Helper who sees guests only (screens and API), unlinking with the data kept | studio | desktop |
| Two editors: 100 parallel edits of an own and of a shared table | editors | API, two sessions |
| Two browsers: both changes arrive; a shared table warns the second writer | editors | desktop, two contexts |

Device choice: building the hall is desktop work (the phone layout says so). Autoseat is run on the
desktop because the phone layout of the editor has no button for it; rules are added on the phone.
Guest steps are all on the phone.

Set-up that goes through the API: the household spec's wedding and family, the editors' wedding
and tables, the studio couple's one household, and reading back what a screen claims to have saved.

## Product defects

1. Low. Seating editor, unseated list: the order differs between server and browser.
   Steps: a wedding with guests named in both Cyrillic and Latin, a Ukrainian browser, open the
   seating page. Expected: one order, no hydration error. Actual: the server lists Latin names
   first, the browser Cyrillic first; React error #418, the tree is drawn again.
   Cause: `apps/web/src/lib/floor/guest-list.ts` uses `new Intl.Collator()` with the runtime's
   default locale. Test: `couple.spec.ts`, "the unseated list has one order", marked `test.fail`.

Observation, not filed as a defect: the brief names seating as phone work, and the phone header of
the editor offers no autoseat (`components/seating/top-bar.tsx`). Worth a product decision.

## Checks

- `pnpm lint`, `pnpm typecheck`: pass.
- `pnpm e2e --repeat-each=3` with a rebuild: 18 passed, 186 s in all, on 4 cores with load about 10.
- `pnpm e2e` with a reused build: 6 passed, about 60 s.
- `E2E_WEBKIT=0 pnpm e2e`: 6 passed, about 55 s.

## Not covered

- Real Telegram, its in-app browser (only its user agent), real devices.
- The free plan's AI generation limit being used up; yearly billing and other payment outcomes.
- `e2e/seating/smoke.mjs` stays a separate script and was not run here.
