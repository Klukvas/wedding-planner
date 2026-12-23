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
  The body kept its 360 px minimum here; round 3 removes it.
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

## QA fix round 3 (P6-web-qa3.md)

G1. A diet or allergy note that goes away takes every stored file that can contain it (D17).

| How the note goes                                       | Stored diet files    |
| ------------------------------------------------------- | -------------------- |
| guest withdraws; couple clears it                       | deleted at once      |
| guest, household or companion removed; bulk delete      | deleted at once      |
| retention; guest erasure; journal replay after restore  | deleted at once      |
| note left behind by an earlier household deletion       | deleted by retention |
| household edit, split, merge; import (it only adds)     | kept                 |

- Files: kitchen summary, kitchen CSV (the caterer's lists), restaurant package. Guest CSV/XLSX
  and the wedding and account data archives are streamed, never stored; the archive leaves out
  files that are marked. An export still being made checks its notes, locked, before and after
  the upload and fails with `data_removed`. A storage refusal does not fail the removal: the row
  is expired at once and the cleanup scan retries. A removal waits for the storage 2 s at most.
- The print page says why a file is gone and offers a new one; a page left open gets a message
  instead of a file.

G2. The minimum width is gone. Every route was measured at 320 px in uk, pl and en, with menus
and dialogs open: no page scrolls sideways. Fixed: plan names in the price table, the password
reset link, the two role cards at registration, the buttons of an out-of-date export. Left as
they are: tab rows and the template shelf scroll in their own area; negative margins of link
buttons; the decorative art inside the invitation preview, which is clipped.

G3. `Payment.refundedAmountMinor` (migration 20261224160000) follows the transaction's total, or
adds the refund when an event brings no transaction, once per event id, never above the sum
paid. Renewal charges have no purchase row and are left out. Payments refunded before this
migration show no sum. A refund event without a transaction still counts as a full reversal, as
before.

## Uploads (P6-acceptance J1, J2)

Every upload of a file that has a row goes the same way (`apps/api/src/infra/stored-files.ts`):
commit the row already expired (`expiresAt = createdAt`), upload outside any transaction,
activate in a second transaction. Exports, vendor contracts, site photos, AI pictures, studio
logos. Data archives are streamed; the deletion journal has one fixed key and no row.

| What happens to a pending upload                  | What removes the object                     |
| ------------------------------------------------- | ------------------------------------------- |
| the process dies, nothing else                    | cleanup scan, 15 min after the row          |
| a note is withdrawn or removed                    | at once; repeated by the scan after 15 min  |
| guest erasure, retention, wedding or studio gone  | the row stays, the scan takes it            |
| the upload or the activation fails                | at once, else the scan                      |

- A row marked deleted within 15 min of its creation gets one more removal afterwards, since an
  upload may have landed later. An upload is aborted after 2 min (S3 driver).
- Wedding and studio deletion detach the rows (`weddingId`, `studioId` empty) instead of losing
  them to the cascade; the scan deletes such a row once the object is gone.
- Export keys now carry a suffix per attempt (`exports/{jobId}-{suffix}.pdf`): read the key from
  the row.
- A withdrawal no longer waits for an export being stored; that export fails with `data_removed`.

Round 3 (P5-api-acceptance.md, findings 1-7):

- Every storage call takes an abort signal and has its own limit (upload 2 min, download and
  folder removal 1 min, the rest 15 s). A cron scan still going after 30 s is left to finish
  while the others run, and is not started twice.
- When the reply to an activating commit is lost, the live row is kept: only a pending or already
  dropped file is removed. The request still answers with an error. A photo kept this way may be
  on no page and then still counts toward the wedding's picture limit.
- A reply that refuses some keys of a folder is a failure. A refused row goes to the back of the
  queue (`expiresAt` moves to now).
- Erasure and deleting an export wait 2 s for the storage at most.
- `restore.sh` on the live system removes exports the restored database does not name
  (`reconcile.cli.js`) and only lists other unnamed objects.

## Restore script, extra round (P5-api-acceptance A, B, C, E)

- `restore.sh` restores, migrates and replays into `wedding_restore_*`; `wedding` changes only
  by a rename of both databases in one transaction. The safety copy must be taken and read back.
  A failed or interrupted run puts the previous database back up to the moment the application
  has started; after that the restored one stays and the remaining commands are printed.
- It refuses to start without room in the database volume (live size + 4 x dump + 128 MB): a full
  disk stops the server, the live database with it.
- A failed or unsynced export of the current journal stops the restore while the live database
  still has readable `DeletionRequest` rows.
- `replay.cli.js` exits 75 when only the storage did not confirm; `check` validates a journal
  read from stdin. The script needs a deployed release that has both.
- Removing or replacing a contract and removing its vendor wait 2 s for the storage.
- `RESTORE_DB` from the settings file works as from the environment and refuses `--yes`.
- Not covered: `kill -9` leaves the application stopped and the copies behind (the next run names
  them); two restores at once are not prevented; a journal cut exactly between lines passes.

