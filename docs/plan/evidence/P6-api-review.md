# P6 API and operations: review

VERDICT: FAIL (3 high, 7 medium, lows). Checkout 3a5d61f, WP_SLOT=5. Not changed: no source edits.
"Reproduced" = seen in a run. "Read" = from the code only.

## High
H1. A studio can end up with two running subscriptions, and cancelling leaves one charging unseen. Reproduced.
 billing.service.ts:213 (the reuse filter includes providerProductId), :375 (`billed` looks only at existing subscriptions), :385 `current`, :308 `shown`; effects.ts:144 (double-payment check covers weddings only).
 Scenario: the owner opens a Start checkout, then a Pro one, and pays both. Two rows are `active`. No log line. `cancel` stops Pro only; the cabinet then shows "Pro, scheduled_cancel" while Start stays active.
 Expected: one subscription per studio, or a visible conflict; cancel covers everything billed.
 Remedy: allow one open purchase per studio; on a second activation alert and cancel the surplus one; return all billed subscriptions in the DTO; cancel all of them.
H2. Cron backup and restore do not use the deployed release. Reproduced with the real scripts and compose file, a stub Dockerfile and a stub smoke check.
 scripts/deploy/lib.sh sets no IMAGE_TAG; backup.sh:21, restore.sh:50, 60, 68, 74.
 Scenario: r2 deployed, checkout moved on. backup.sh built `worker:latest` from the undeployed tree. `restore.sh --yes` built and started `:latest` for api, web and worker, while var/releases/current still said r2. Once `:latest` exists it is never refreshed, so later restores start an ever older release.
 Remedy: lib.sh takes IMAGE_TAG from $RELEASE_DIR/current; use --no-build in backup and restore; fail when the image is missing.
H3. The owner of a lapsed studio cannot delete the account or its couple-less weddings. Reproduced.
 packages/core/src/policy.ts:105 (read-only applies to settings/delete), deletion.service.ts blockers (`sole_owner`).
 Scenario: studio with a couple-less wedding, subscription expired. Account deletion: 409 sole_owner. Wedding deletion: 403 read_only. Inviting a couple: read_only. Unlinking is refused without a couple (read). Paying again is the only way out, against the brief's right to delete.
 Remedy: let the studio owner use settings/delete when lapsed or over the limit, as the archive rule already does.

## Medium
M1. Double payment for one wedding. Reproduced. billing.service.ts:213, :240-249, effects.ts:144.
 Reuse is per user and product, so partner + buyer + second currency gave 3 paid rows. With a provider that takes 400 ms, 4 parallel clicks opened 4 payable pages, because a pending row without a URL is marked `failed`. The only signal is logger.error, which does not go to Sentry.
 `failed` rows are skipped by reconciliation (reconcile.ts:68), so a lost webhook for such a page is never made up (read).
 Remedy: one open purchase per wedding; wait for or re-create the URL under a lock; send the alert to Sentry; reconcile `failed` rows that have a checkout id.
M2. Amount and currency of the paid order are ignored. Reproduced: a signed event with 1 USD for a 999 UAH order gave Full and recorded 99900 UAH. effects.ts:103-140. A product mismatch gives no plan, but is only logged and answered `processed`. Remedy: compare, store what was paid, alert (discounts and tax may differ legitimately).
M3. Reconciliation cannot undo a wrong `canceled`. Reproduced: provider active, ours canceled, still canceled afterwards and reconciledAt set. effects.ts:196. (`expired` is corrected.) Remedy: the final-state rule applies to webhooks, not to reconciliation.
M4. Retention depends on mail being accepted. Reproduced: with a mail provider that always refuses, phone numbers were still there after a simulated year. retention.ts:99-112. Remedy: after N failed tries record the attempt, alert, and start the 14 days.
M5. Backups. (a) before-restore-*.dump is never pruned (reproduced with a 90-day-old file) and is never encrypted (read), so it keeps erased people. (b) Without BACKUP_KEY_FILE a plain dump is uploaded to the bucket (read, backup.sh:24-50). (c) Failure is written to a log file only; nobody is told (README cron line). Remedy: same pruning and encryption; require the key when a bucket is set; a failure ping or mail.
M6. PAYMENTS_DRIVER=creem in production silently uses the test API when CREEM_API_BASE is unset (reproduced, env.ts:59): test cards would presumably buy Full. Remedy: require it in production.
M7. Erasing a guest leaves printed exports that name them in storage for up to 7 days. Reproduced with a planted export file. erase.ts eraseGuest. Remedy: delete the wedding's export files.

## Low
- Provider down: checkout answers 500 internal_error, should be 503 unavailable (reproduced). The billing page still opens.
- After a studio handover and deletion of the former owner's account, Studio.contactEmail keeps their address (reproduced).
- A chargeback on a subscription leaves the studio active until Creem sends a subscription event (reproduced; a stated decision, owner to confirm).
- The export lacks AI texts (reproduced), and, by reading, timeline shares, team invites and studio links. Files with deletedAt set become empty entries (read).
- WebhookEvent payloads keep user and wedding ids after deletion (reproduced), with no retention.
- Households deleted by the couple keep name and e-mail in the database (reproduced); contacts go at retention, names with the wedding.
- api and worker get the whole env file, including BACKUP_S3_* and POSTGRES_PASSWORD (read, compose:14).
- Purchases made after the restored backup have no row, so their webhooks grant nothing (read).
- An invalid signature is answered 410; 401 or 400 is usual.

## Personal data and what removes it
Wedding deletion (cascade): Wedding, WeddingMember, Event, Household, HouseholdEventInvite, Guest, InviteToken, GuestSession, EventResponse, ResponseRevision, RsvpSubmission, DietaryNote, HouseholdMessage, MenuOption, DeliveryLog, FloorPlan/Element/Version, SeatAssignment, SeatingRule, WeddingSite, StoredFile, ExportJob, AiGeneration, Budget*, Vendor, VendorPayment, TimelineItem, TimelineShare, TeamInvite, NotificationLog, ActivityLog, WeddingStudioLink. Storage: every StoredFile key plus the weddings/{id} prefix, swept again for 2 days.
Account deletion: User, Session, EmailToken, NotificationPreference, memberships (cascade); TeamInvite by address; ActivityLog labels; a studio with one member.
Kept: Payment (accounting; links set to null), DeletionRequest (ids and dates), WebhookEvent, ActivityLog user ids.
Retention: dietary notes, phone, e-mail, household note, logistics note, messages, exports. FloorPlanVersion holds ids only.
Redis: import previews and payment URLs expire; queued mail is sealed; failed jobs are kept 3 days; rate-limit keys are hashed.
Checked by searching every table for names, addresses, phone and ids after wedding + account deletion: only WebhookEvent and DeletionRequest ids remained; both stored files were gone.

## Sound
- Money: HMAC over raw bytes (one added space is refused); 12 parallel copies: 1 processed, 11 duplicate; parallel completion and refund end refunded; past_due does not extend access; resubscribing after cancel works; a wrong product gives no plan.
- Fake payment routes: 404 with Creem; production refuses the fake driver unless ALLOW_FAKE_PROVIDERS is set.
- Access: studio member forbidden, other studio or wedding not_found, missing CSRF token refused on all four studio billing actions.
- Quotas under parallel requests: 5 of 12 tables, 3 of 9 AI, 1 of 5 couple weddings, 10 studio weddings, Pro team of 3. Budget, timeline, shares and PDF: refused on Free, accepted on Full, refused after a refund, data still readable.
- Privacy: cancel racing execution ends in one consistent state; replay twice is harmless; the journal holds ids and dates; no hashes in the export.
- Operations: failed api health and failed migration both returned to r2 by themselves (stub images). Read only: non-root users, CA as a build secret, .dockerignore, X-Forwarded-For handling, Caddy masking covers the token routes in the app.

## Runs
My tests: /tmp/claude-0/s/069090075547/scratchpad/p6rev/test (20 pass; they print observations and assert little). Script replica: .../opsrepro.
Existing billing, quotas and privacy suites: 41 pass; api-unit: 48 pass. They do not cover the findings above.
Not checked: real images, real Creem, live proxy logs, public certificates, S3 upload.
Containers, volumes and images of the replica were removed; the shared services are running.
