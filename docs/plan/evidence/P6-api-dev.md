# P6, server side and operations (dev)

Branch `feat/p6-api`, not committed. Everything about production is **not agreed with the owner**
and was never deployed.

## API

All paths are under `/api/v1`. Contracts: `packages/core/src/contracts/{billing,privacy}.ts`.

| Method and path                                      | Who                        | Notes                                                                             |
| ---------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------- |
| `GET billing/prices`                                 | public                     | `currency`, `weddingCurrency`, `locale`; returns the default currency             |
| `GET billing/tls-check?domain=`                      | public                     | 200 only for an existing studio subdomain (Caddy on-demand TLS)                   |
| `POST billing/webhooks/:provider`                    | signature                  | `{status: processed \| stored \| duplicate}`                                      |
| `GET billing/fake/checkouts/:checkoutId`             | buyer                      | fake provider only; now also returns `requestId`                                  |
| `POST billing/fake/checkouts/:checkoutId/complete`   | buyer                      | fake provider only                                                                |
| `POST billing/fake/events`                           | buyer                      | 404 in production or with Creem; any signed event, late, repeated or lost         |
| `GET weddings/:weddingId/billing`                    | billing read               | plan, prices, payments (couple only); the return page polls this                  |
| `POST weddings/:weddingId/billing/checkout`          | billing write (couple)     | `{currency?}` -> `{requestId,url}`; 409 `already_purchased`, `covered_by_studio`  |
| `GET studios/:studioId/billing`                      | studio member              | subscription, plans, usage, payments (owner only)                                 |
| `POST studios/:studioId/billing/checkout`            | owner                      | `{planKey,interval?,currency?}`; 409 `already_subscribed`; yearly behind the flag |
| `POST studios/:studioId/billing/change-plan`         | owner                      | 202; effect arrives by webhook                                                    |
| `POST studios/:studioId/billing/cancel`              | owner                      | 202; scheduled for the period end                                                 |
| `POST studios/:studioId/billing/portal`              | owner                      | `{url}`                                                                           |
| `GET weddings/:weddingId/privacy`                    | settings read              | pending deletion, retention date, notice, purge                                   |
| `POST/DELETE weddings/:weddingId/privacy/deletion`   | settings delete            | POST needs `{password}`; 30 days                                                  |
| `GET weddings/:weddingId/privacy/export`             | settings read              | zip: `data.json`, `csv/`, `files/`                                                |
| `GET weddings/:weddingId/privacy/guests/:id/export`  | dietary read               | one guest, with the consent log                                                   |
| `POST weddings/:weddingId/privacy/guests/:id/erase`  | settings delete            | `{confirm:true}`, 204                                                             |
| `GET privacy/account`                                | signed in                  | pending deletion and blockers                                                     |
| `POST/DELETE privacy/account/deletion`               | signed in                  | POST needs `{password}`; 409 `subscription`, `studio_owner`, `sole_owner`         |
| `GET privacy/account/export`                         | signed in                  | zip                                                                               |

For the web package: the success URLs are `/app/w/{id}/billing?checkout={requestId}` and
`/studio/billing?studio={id}&checkout={requestId}`; account mail links to `/app/account`.
Those pages do not exist yet.

## Decisions

- Cron scans: `billing-reconcile` (once a day under a lease), `privacy-deletions`,
  `privacy-journal`, `privacy-retention`.
- `providerPaymentId` holds the provider's order id: refunds, disputes and transactions match on it.
- A cancelled subscription is not revived by a resent older event (a manual resend gets a new id
  and time).
- A full refund or dispute removes Full; a partial refund does not. Subscriptions follow only
  `subscription.*` events and reconciliation.
- Deletion journal: `DeletionRequest` rows mirrored to `journal/deletions.jsonl`; `replay.cli`
  unions both. `journal.cli export|import` serves backup and restore.
- Failed BullMQ jobs keep a masked message and stack frames only.
- No couple portal link: the merchant of record mails receipts, and `Payment` has no customer id.
- No migration was needed.

## Creem facts checked at docs.creem.io (not yet run against a test account)

`GET /v1/checkouts?checkout_id=`; `POST /v1/subscriptions/{id}/cancel`
`{mode:'scheduled',onExecute:'cancel'}`; `POST /v1/subscriptions/{id}/upgrade`
`{product_id,update_behavior}`; `GET /v1/subscriptions/search` and `/v1/transactions/search` with
`page_number`, `page_size`, `pagination.next_page`; `POST /v1/customers/billing`. Automatic webhook
retries keep the event id; a manual resend gets a new one.

## Checks (WP_SLOT=5, slot databases recreated)

`pnpm lint`, `pnpm typecheck`, `pnpm test` (443), `pnpm test:api` (337): all pass.
Tests of this package: `billing`, `quotas`, `privacy` (integration), `privacy`, `providers` (unit).

## Production stack, verified locally (project `wp-p6-check`, then removed)

- All four images built (`--network host`, CA as build secret `ca`); web, api, worker run as uid 1000.
- Compose up: every service healthy, `migrate` exit 0; `smoke.sh` 10/10.
- Through Caddy: registration, checkout and fake webhook, photo upload, AI job in the worker,
  mail written by the worker, wedding export, studio subscription and subdomain certificate;
  an unknown subdomain got none.
- Access logs showed `/i/[redacted]?token=[redacted]`. A Postgres error detail quoting an e-mail
  was found there and fixed (`log_error_verbosity=terse`).
- `deploy.sh` with pre-deploy backup, encrypted dump and journal uploaded to a throwaway MinIO,
  an old object pruned; `rollback.sh` to the previous tag.
- `restore.sh`: rehearsal into a scratch database, then a live restore of a dump taken before a
  guest erasure; the replay removed the guest again.

Not verified: public certificates, real Creem/Resend/S3/Sentry, `up` on a clean server without
the local build cache, `deploy.sh` returning by itself after a failed release.

## Deviations and open points

- Web has no Sentry: `apps/web` is outside this package.
- PDF, budget and timeline modules are still empty, so their tariff limits are tested at the
  entitlement level (`Plans.assertFeature`) only.
- `change-plan` upgrades with immediate proration, downgrades included; the owner should confirm.
- File storage with `STORAGE_DRIVER=fs` is not part of `backup.sh`; production should use S3.
- The `migrate` image carries the build dependencies (2.6 GB); `api` is 1.1 GB because the
  Prisma CLI comes in as a peer dependency.
- `docs/plan/evidence/creem-api.md` was not edited (not owned).

## Fix round 1 (review `P6-api-review.md`)

Branch `fix/p6-api`, not committed. Migration `20261224000000_billing_safety`: payment status
`held`, `Payment.paidAmountMinor|paidCurrency|refundDue`, `Wedding.retentionNoticeTriedAt`, and
one pending payment per wedding and per studio (older duplicates become `failed` first).

| Finding | What changed |
| --- | --- |
| H1 | One open page per studio; another price gives 409 `checkout_open` unless `replace`. All subscriptions are listed and cancelled; a second payment is `refundDue: duplicate` and reported. |
| H2 | `backup.sh` and `restore.sh` take `var/releases/current`, require its images, never build. |
| H3 | A lapsed or over-limit studio owner keeps `settings/delete` (couple-less weddings). |
| M1 | Same rule per wedding, under the lock plus a partial index; parallel clicks wait for one page; `failed` checkouts are reconciled for 30 days. |
| M2 | The money rule in `effects.ts`; what fails it is `held`. |
| M3 | Reconciliation may undo a final state. |
| M4 | The 14 days run from the first attempt when mail fails; reported daily. |
| M5 | Before-restore dumps are encrypted and pruned; a bucket needs the key; `BACKUP_PING_URL`. |
| M6 | `CREEM_API_BASE` is required in production. |
| M7 | Erasing a guest removes the wedding's stored exports and pending export jobs. |
| Lows | 503 when the provider fails; contact address cleared; subscription disputes reported; export has AI texts, timeline links, invitations, studio links, no empty files; event contents emptied at 90 days and with deletion; deleted households lose contacts after 30 days; app containers get blank backup and database-password variables; purchases are rebuilt from signed metadata; bad signature is 401. |

Decisions to confirm with the owner: a surplus subscription is not cancelled automatically; a
disputed subscription charge is reported but access still follows `subscription.*` events; any
discount holds the purchase.

Script proof: a throwaway project `wp-fix6` with **stub application images** (tags `r1`, `r2`)
and real Postgres, Redis and Caddy. After the checkout moved to `r3`, backup and restore ran the
`r2` images and after a rollback the `r1` images; no `r3` or `latest` image appeared. The project
and its images were removed.

Not verified against Creem itself: the money rule follows the documented webhook example, and the
`GET /checkouts` reference embeds the full `order`; how tax-inclusive orders report `amount` must be
checked in test mode. The same reference allows `subscription` to be a bare id: a second studio
payment recovered only by reconciliation is then reported by the subscription alert but not marked
`refundDue`. Also not run: real application images, S3 upload.
