# P6 web: billing, privacy, public pages, error reporting

Branch `feat/p6-web`, with `fix/p6-api-2` merged in. No API or migration changes of its own.

## Where things are

- Couple billing: `app/app/w/[id]/billing/`, studio billing: `app/studio/(cabinet)/billing/`,
  the fake provider's payment page: `app/app/checkout/[checkoutId]/`. Shared parts:
  `components/billing/`.
- Privacy: `components/privacy/`. Blocks are added to wedding settings, account settings, the
  studio team page, the wedding and studio layouts and the wedding list.
- Error reporting: `lib/reporting/`, `instrumentation.ts`, `instrumentation-client.ts` and the
  `app/monitoring` route.

## Behaviour worth knowing

- Success is only what `GET billing` says. The return page polls every 2 s for a minute, then
  offers to check by hand. The address proves nothing.
- While an open payment page has the chosen currency, only "continue" is offered. Another
  currency asks: continue or replace.
- A held payment has one notice (sum charged, checked by hand, support address); offers to pay
  and the no-plan banner step aside while it is there. The verify-email banner stays: receipts
  and the answer from support go to that address.
- The studio billing page shows the plan whose limits apply (highest active one), not the one
  with the latest provider event.
- Studio limit notices link to billing with `?from=`, and billing links back.
- A locked feature links to billing with `?from=`; the way back is kept in `sessionStorage`
  across the provider.
- The test payment page answers 404 unless the API runs the fake driver (the page asks the API
  on the server). `POST billing/fake/events` is refused in production by the API.
- Downloads are fetched, so a refusal is a sentence on the page.
- Without `SENTRY_DSN` nothing is sent, `/monitoring` answers 404 and no client chunk contains
  the reporting code. A report carries the error type, a fixed code, stack frames and a path;
  no message, from the web, API or worker. Operator alerts about payments and retention are the
  exception: we write them ourselves, with ids only.
- Money has one formatter (`formatMoney` in `@wp/core`); the rule is in `design/system.md`.

## Public pages (findings of P6-landing-qa.md)

2, 3, 7, 9 are fixed in `messages/*/landing.json`. 6: prices come from `GET /billing/prices`,
with the plan seed as fallback. 10: only the OG title wrap. 4, 5, 8 and the rest of 10 need the
new shots.

## Product shots

`pnpm exec tsx scripts/capture-landing.mjs`, with a production build, API and web running.
About 40 s per language on a loaded 4-core machine. `OUT_DIR` writes elsewhere, `ONLY=uk`
takes one language. It localises the demo data, captures, and re-seeds it at the end.
`writeWedding` in `scripts/synthetic/write.ts` is now exported for it.

The shots in `components/landing/shots` are not recaptured yet: run it once the UI is frozen,
then look at every file.

## Checks

- Fresh slot 0 databases, `db:migrate`, `seed:demo`.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` pass.
- Browser runs on the production build at 360, 768 and 1440 (overflow, 40 px targets, axe,
  console): couple payment outcomes, studio subscribe, change, cancel, past due, lapsed, held,
  export, guest export and erasure, wedding and account deletion and cancelling them, helper.
- Not checked in a browser: yearly billing (flag off), several subscriptions at once, reduced
  motion turned off, a real error arriving at Sentry, export of a very large archive.

## Gaps and deviations

- API: no way to undo a scheduled cancellation (the page offers a new subscription), no studio
  deletion (it goes with the owner's account), no fake event for a failed or held payment
  (held was checked by setting the row in the database).
- Reporting sends envelopes itself through `/monitoring` instead of the Sentry SDK: the content
  policy stays `connect-src 'self'` and guest pages load nothing extra.
- An unknown test checkout shows the not-found content with status 200, because the route
  streams behind `app/app/loading.tsx`.
- Changing a studio plan takes effect at once with proration; the dialog says so.

## QA fix round 1 (P6-web-qa.md)

- F1-F3, F5-F12 fixed; F13 is left for the owner. F4: `seating.json` belongs to the editor
  branch, which removes the word there.
- Checked at 360, 768 and 1440 in uk, pl and en: held payment (couple and studio), limit toast,
  studio limit links and the way back, two subscriptions, account deletion, consents. Lint,
  typecheck, unit and API tests and the build pass; axe reports nothing on those screens.

## QA fix round 2 (P6-web-qa2.md)

- N1-N10 and the F7 leftover fixed. Three-column plan tables stack the row names below 480 px.
  The body keeps its 360 px minimum, so a 320 px window scrolls sideways as before.
- A withdrawn consent is `field: 'dietary', to: 'withdrawn'` in the feed and history, seen only
  with the dietary permission. The answer digest stays silent about dietary data. Exports turn
  outdated through the `dietary.` activity entry.
- Held studio payment: only the owner is told, since billing is the only source of it; members
  still read that the subscription is not active.
- Checked in the browser at 360, 768 and 1440 (seating banner and interval dialog at 1440); axe
  reports nothing on the changed screens except the seating editor and the error page, which
  were not scanned.

Gap: no e-mail tells a studio owner about a disputed charge; there is no billing mail to build
it on. The studio keeps its plan until the provider's subscription event, and the operator is
alerted.
