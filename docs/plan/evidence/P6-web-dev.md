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
- A held payment is announced at the top and again beside every offer to pay.
- A locked feature links to billing with `?from=`; the way back is kept in `sessionStorage`
  across the provider.
- The test payment page answers 404 unless the API runs the fake driver (the page asks the API
  on the server). `POST billing/fake/events` is refused in production by the API.
- Downloads are fetched, so a refusal is a sentence on the page.
- Without `SENTRY_DSN` nothing is sent, `/monitoring` answers 404 and no client chunk contains
  the reporting code. A report is built from the error and a path only, then scrubbed of link
  tokens, queries, addresses, phone numbers and quoted text.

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
- Deployment: `docker-compose.prod.yml` does not pass `SENTRY_DSN` to the web service, and
  browser reporting also needs it at build time.
- Reporting sends envelopes itself through `/monitoring` instead of the Sentry SDK: the content
  policy stays `connect-src 'self'` and guest pages load nothing extra.
- An unknown test checkout shows the not-found content with status 200, because the route
  streams behind `app/app/loading.tsx`.
- Changing a studio plan takes effect at once with proration; the dialog says so.
