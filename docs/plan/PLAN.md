# Plan

Read together with `docs/BRIEF.md`. The brief wins on product behaviour; this file wins on structure.

## 1. Architecture

pnpm monorepo, TypeScript strict everywhere (TypeScript 5.9.x: decorators metadata and lint tooling; TS 7 native is not needed).

```
apps/web        Next.js 16 App Router, Tailwind 4, next-intl, port 3000
apps/api        NestJS 12: main.ts (HTTP :4000), worker.ts (BullMQ processors), Playwright PDF in the worker
packages/core   pure domain code, no IO: zod contracts, policy, geometry, seating, time, entitlements, search, parsing
packages/db     Prisma 7 schema, migrations, client factory (adapter-pg), plan seed
config/         @wp/config: brand.ts, plans.ts (seed), limits.ts, fonts.ts
messages/       uk.json / pl.json / en.json split by namespace: messages/<locale>/<namespace>.json
e2e/            Playwright suites     scripts/  dev, seed, deploy, backup     legal/  drafts     design/  PNG evidence
```

- The browser only talks to the web origin; Next rewrites `/api/*` to the API. Server components call the API directly and forward cookies.
- API is REST under `/api/v1`. Every body, query and param goes through a zod schema exported from `packages/core/src/contracts/<area>.ts`; web imports the inferred types. Errors: `{error:{code, message, details?}}`, `code` is a stable snake_case key that web translates.
- Money is integer minor units + ISO currency. Instants are UTC `timestamptz`; wall-clock dates and times are stored as local `date` / `HH:mm` plus the wedding IANA timezone and resolved in `core/time` (luxon).
- Soft limits and prices are data: table `Plan` seeded from `config/plans.ts`, only inserting missing keys, so edits in the DB survive releases. Cached 60 s.

### Auth
Email + password (scrypt), opaque session id in httpOnly SameSite=Lax cookie, only its hash in DB, 30-day sliding expiry. Email verification and reset by single-use hashed tokens. CSRF: mutating requests need a same-origin `Origin` and the `x-csrf-token` header matching a token bound to the session (double submit for guests).

Every registration form reads `GET /api/v1/auth/documents`. With `legalDocuments` off by default, forms omit document links and acceptance, and the API ignores any submitted acceptance. When enabled, the API and worker require approved versions and URLs for all three languages in `config/legal.ts`. Registration requires explicit acceptance of the terms and matching document versions for the form locale. The new account records `termsAcceptedAt`, `termsAcceptedLocale`, `termsVersion` and the version of the policy shown (`privacyNoticeVersion`). If the lookup fails, registration waits for a retry.

### Access policy
One pure function `can(actor, wedding, section, action)` in `core/policy`. Sections: `overview guests invitation seating budget timeline print settings billing team`. Every Nest route must carry `@Public()`, `@Authenticated()`, `@WeddingAccess(section, action)`, `@StudioAccess(role)` or `@GuestAccess()`; a test enumerates routes and fails on a missing decorator. The wedding id always comes from the path and nested ids are always looked up scoped by weddingId; a foreign id answers 404.
Ownership rules (unlink, lapsed subscription, archive) are computed by `core/policy` from facts, never stored as copies.

### Tokens
- Household link: `/i/{token}`. The DB may hold only a hash, but the couple must be able to copy the same link again. So token = base62 of 128 bits of `HMAC-SHA256(INVITE_TOKEN_SECRET, tokenId:generation)`; DB stores `sha256(token)`, generation and revokedAt. Reissue bumps generation. The secret lives in env only.
- `/i/{token}` is a route handler: rate limit, exchange for a guest session cookie (per wedding), 303 to `/g/{publicId}`. `/g/*` serves wedding-wide Open Graph without a cookie (so messenger previews work) and a neutral "open your personal link" page. "Opened" is recorded by a client beacon, not by GET, so link previews do not count as opens.
- Timeline share links and consent/unsubscribe links use the same HMAC scheme with different domains. Table finder slug is a random 64+ bit slug.
- Log serializer masks `/i/*`, `/t/*`, `/find/*` and unsubscribe paths. API request logs omit User-Agent and query strings. Free text and URLs mask formatted and percent-encoded phones, including IPv4-shaped numbers, accepted short national numbers and international numbers with at least seven digits after a plus. Keep addresses in a separate structured field.

### Providers (interface, local, real)
`StorageProvider` (filesystem `var/storage` | S3), `MailProvider` (files in `var/mail` | SMTP | Brevo), `PaymentProvider` (fake with a local checkout page and signed webhooks | Creem), `LlmProvider` (deterministic fake | HTTP), `ImageProvider` (generated SVG/PNG placeholder | fal.ai), Sentry no-op without DSN. Selected by env, default local; the app starts with no secret set in dev and test. In production missing secrets fail startup.

### Floor plan
- Units are centimetres. Geometry in `core/floor`: seat positions are a pure function of element → `Seat[] {index, x, y, angle}`; the same function feeds Konva, SVG for PDF and "find your table".
- Table types: `round`, `rect`, `banquet` (N joined modules), `t`, `u`. Other elements: `stage danceFloor bar column label`.
- Assignment key is `(elementId, seatIndex)`. When a seat disappears the row stays with `elementId = null, seatIndex = null, displacedFrom = label` = the "lost their seat" list. Unique `(eventId, guestId)` and `(eventId, elementId, seatIndex)`.
- Each element has an integer `version`; plan has a monotonically growing `revision`, each changed element stores the revision that touched it. PATCH element with `If-Match`; 409 returns the current element. Other editors poll `GET …/changes?since=revision` every 3 s while visible.
- Undo/redo: immer patches in the client, replayed as ordinary element operations.
- Autoseat: `core/seating/autoseat.ts`, greedy: `together` clusters and households first (largest first), score by group affinity and free seats, `apart` is a hard constraint, then a bounded local-improvement pass. Returns a proposal and unmet reasons, never writes.

### Jobs
BullMQ queues `mail`, `pdf`, `ai`, `cron`. Repeating cron scans every 15 min and decides in wedding time; idempotency by unique `NotificationLog.key`. PDF: one browser, concurrency 2, 60 s timeout, 1 retry.

### Data (Prisma), all tables land in package 0 so parallel packages do not fight over migrations
User, Session, EmailToken, Studio, StudioMember, StudioSubscription, Wedding, WeddingMember (couple|helper + sections), WeddingStudioLink, TeamInvite, Event, Household, HouseholdEventInvite, InviteToken, GuestSession, Guest, EventResponse, ResponseRevision, DietaryNote (separate, consent fields), HouseholdMessage, MenuOption, DeliveryLog, FloorPlan, FloorElement, SeatAssignment, SeatingRule, FloorPlanVersion, HallTemplate, BudgetCategory, BudgetItem, Vendor, VendorPayment, DayContact, TimelineItem, TimelineShare, TimelineShareContact, StoredFile, ExportJob, AiGeneration, Plan, Payment, WebhookEvent, NotificationPreference, NotificationLog, ActivityLog, DeletionRequest.

### Day contacts

- All plans allow up to 200 contacts per wedding. Reading requires `timeline.read`. Creating, editing and deleting require `timeline.write`. Only link revocation remains available to wedding owners in read-only weddings. Copying requires read access to the source section. A guest copy takes the household phone and follows the guest ID across splits and merges. Copies check the displayed `name`, `phoneE164` and, for vendors, `sourceCompany` against the current picker values. A mismatch returns `409 stale_version`.
- Vendor phone changes are compared after normalization against both the copy and the canonical `sourcePhone` stored at copy or refresh time (null for an unusable number). Refresh checks the contact version, vendor timestamp and displayed canonical `phoneE164` or null. Edits, refreshes and removals require `confirmActiveShare: true` for any contact selected in an unrevoked role link, checked under the wedding lock. This includes expired links because moving a date can reopen them. Otherwise the server returns `409 active_share_confirmation_required`. Removing a vendor clears the baseline and leaves the copy. The baseline stays out of responses, logs and exports.
- Timeline item changes still require the paid feature. A contact can be responsible across events. Deleting its event clears the association and increments its version. The cabinet gets the linked ID and name separately from free text. Legacy links and printed documents keep the original fields. Wedding duplication skips contacts, assignments, links and selections.
- Removing a guest, including an RSVP companion, immediately erases the copies and clears assignments. Bulk and household confirmations send the exact resolved guest IDs and loss counts in the JSON body of `POST guests/bulk`. Undo erases and journals any remaining copies before restoring the guests. Retention uses the contact creation cutoff and keeps manual and vendor contacts. Each erased contact has a completed `day_contact` journal record. Replay targets the wedding and immutable contact ID. Hard guest erasure also removes copies by guest ID. Older journal lines default `dayContactId` to null.
- Each privacy export reads permissions and data in one repeatable-read transaction. Wedding and account archives include contact details, source IDs and private notes. A guest report includes only that guest's contact details when the caller can also read the timeline. No private notes or source references appear in that section.

### Timeline links

- New links require a role (`host`, `venue`, `photographer` or `other`) and at least one of `timeline`, `addresses` and `contacts`. The first three roles default to all blocks. Other defaults to timeline and addresses. A contact selection is required exactly when contacts are enabled. Any contact in the wedding is eligible.
- Under `/weddings/:weddingId/timeline`, `POST shares/preview` takes contact IDs and returns the recipient view, expiry, wedding timezone and an opaque `fingerprint`. `POST shares` takes the same draft plus this fingerprint and a request ID. Under the wedding lock the server rebuilds the projection and returns `409 stale_version` for a changed view, expiry, event scope or contact selection. Both require timeline write and the paid feature. Writers can copy active links and revoke any link after a downgrade. The limit is 20 unrevoked links including expired ones. Changing a selection requires a new link.
- Both creation endpoints require a random UUID `requestId` per attempt. An authorized retry returns the existing row before quota or preview checks. A contact uses the UUID as its ID. Erased IDs in the journal and IDs used by another wedding return `409 stale_version`. Link request IDs are unique per wedding and stay out of exports.
- The preview and `GET /public/timeline-shares/:token` share a projection. Event titles use only enabled languages, falling back to the default language, then the first enabled translation or null. Item titles and descriptions are public as written with the timeline. Location requires addresses. Only explicitly selected responsible contacts contribute names. Contact arrival time and event details travel together only for an event in scope. Email, private notes and sources stay private. Edits are live. Deleting a contact cascades to its selections. A contacts-only link with no selections returns 410. Other blocks remain readable.
- Role links close at wedding-local midnight on the third day after the scoped event or the latest event. Expiry follows event and timezone changes. Each listed link and preview includes the current wedding timezone. Without events the link is unavailable. Revocation is permanent. Role hashes use `timeline-role:` before the token so a rollback cannot resolve them as legacy links. Legacy rows have null role and empty blocks, keep the old hash and retain the original JSON without expiry.
- Wedding and account exports include `timelineShareContacts` scoped through both relations. Generated URLs and token hashes stay out of exports. Share activity records only role, blocks, counts and identifiers.

## 2. UI rules
Tokens in `apps/web/src/styles/tokens.css` (semantic names only; the direction is swapped by editing tokens). Primitives in `apps/web/src/components/ui`. lucide icons, stroke 1.5. Fonts are woff2 in the repo, whitelist in `config/fonts.ts`, glyph test on the font files. Invitation template = layout component + token set; the couple's data never contains HTML.

Routes: `/{locale}` landing; `/login /register /forgot /reset /verify`; `/app` (wedding list or redirect); `/app/w/[id]/{overview,guests,invitation,send,seating,budget,timeline,print,settings}`; `/studio/{weddings,halls,brand,team,billing}`; guest: `/i/[token] /g/[publicId] /g/[publicId]/rsvp`; public: `/find/[slug] /t/[token]`.

## 3. Packages

| Id | Scope | Owned paths (new files unless noted) |
|---|---|---|
| P0 foundation | tooling, services, schema, auth, policy, i18n, plans, providers, synthetic data, UI primitives | everything not listed below |
| P0d directions | 2–3 rendered directions | `design/directions/` |
| P1 slice | wedding wizard, events, households, guests, import, first template, link, RSVP, statuses | api `modules/{weddings,events,guests,invites,rsvp}`; web couple shell and guest pages |
| P2 floor | geometry, editor, seating, rules, autoseat, co-editing, versions | core `floor seating`; api `modules/{floor,seating}`; web `seating` |
| P3 invitations | 8 templates, AI helper, wedding site, delivery, reminders, split/merge, change feed | api `modules/{site,ai,delivery,reminders}`; web `invitation send templates` |
| P4 studios | dashboard, couple invite, helpers, hall templates, brand, ownership | api `modules/{studios,team,halls}`; web `studio`, team settings |
| P5 print & day | PDF, table finder, gift, budget, timeline, notifications | api `modules/{print,finder,budget,timeline,notifications}` |
| P6 money & law | billing, Creem, consent, retention, deletion, backups, deploy, landing, polish, measurements | api `modules/{billing,privacy}`; `legal/`, `scripts/deploy` |

Order: P0 ∥ P0d → P1 → P2 ∥ P3 ∥ P4 → P5 ∥ P6 → integration → final e2e and measurements.
Per package: dev → verify → review → design (UI) → live QA, max 3 fix rounds. The cut line from the brief applies when time runs out.

Parallel worktrees set `WP_SLOT=n`: web port `3000+10n`, api `4000+10n`, database `wedding_n`, Redis db `n`.

## 4. Test matrix
| Risk | Level | Where |
|---|---|---|
| Access: couple, studio, helper, guest, foreign wedding; unlink; lapsed subscription | unit (policy) + api integration | P0, P4 |
| Every route has an access decorator | api | P0 |
| Invite tokens: hash, revoke, rate limit, cookie exchange | unit + api | P1 |
| Seat positions; assignment stability on table or hall change | unit + api | P2 |
| Rules and autoseat | unit | P2 |
| Two editors, 100 parallel edits, 0 lost | api integration | P2 |
| Household split and merge | api | P3 |
| Deadlines and reminders across DST | unit | P1, P3 |
| Quotas and plans | unit + api | P0, P6 |
| Creem webhooks: signature, idempotency | api | P6 |
| Dietary consent and retention | api | P1, P6 |
| Font glyph whitelist | unit | P0 |
| Couple path, studio path | e2e | final |

## 5. Council decisions (these override sections 1–3 where they differ)

Two independent auditors (architecture; security and law) answered approve-with-changes. Accepted:

### Data
- D1 `WeddingSite {weddingId unique, templateKey, tokens, content per locale, gift, photoAlbumUrl, publishedAt}`: invitation and site content had no home.
- D2 Full Prisma schema with every field lands in P0 (multi-file). Later migrations are created only by the orchestrator's assignment, one package at a time.
- D3 `Wedding.date` (local date) is stored apart from event dates and drives entitlement, archive and retention. Finder window uses event dates. `Wedding` also has `publicId`, `finderSlug`, `finderEnabled`, `finderDaysBefore/After`, `rsvpDeadline`, `retentionNoticeAt`, `purgedAt`.
- D4 `Household {plusOnesAllowed, version, firstOpenedAt, emailOptOutAt}`; `Guest {needsTransfer, needsLodging, logisticsNote}`; `EventResponse` unique `(eventId, guestId)`.
- D5 `SeatingRuleMember {ruleId, guestId XOR householdId}` instead of id arrays: referential integrity.
- D6 `TimelineItem.dayOffset`: 00:30 belongs after the banquet, not before the ceremony.
- D7 `PlanPrice {planKey, currency, interval, amountMinor, providerProductId}`: the provider has one currency per product.
- D8 `Studio {isVenue, subdomain unique}`. `WeddingStudioLink {linkedAt, unlinkedAt, fullAccessAtUnlink}` is kept after unlink; partial unique on active link. If the studio lapsed before unlink the couple still keeps Full until date + 30 days (the couple must not pay for the studio's lapse).
- D9 Account deletion removes membership only while another owner exists; deleting a wedding is a separate action; an active subscription is cancelled first.
- D10 `config/features.ts` flags, enforced in navigation and API: the cut line needs a clean switch.
- D11 Table labels are not unique (brief: kept on copy); warn about duplicates before print and finder use.

### Tokens and guests
- D12 One `InviteToken` row per issue `{householdId, tokenHash unique, keyVersion, generation, revokedAt}`, several active allowed (merge keeps both links). A revoked token is recognised and gets its own page.
- D13 `GuestSession` references the InviteToken and is checked on each request; revoke or reissue kills it. Household is resolved through the token, guests through the current household.
- D14 Guest mutations carry `householdPublicId` and `householdVersion`; mismatch gives 409 and reload (two families on one phone, two relatives at once). RSVP submit has an idempotency key.
- D15 `/i/{token}` redirects to `/g/{publicId}`. The guest page has "copy my personal link", derived on the server from the session, so "open in Safari" from an in-app browser has a way back. Without a cookie the page explains which message to open. Personal invitations and replies (including after the deadline), editor previews, invitation emails and reminders explain who may have supplied guest data. Anonymous, revoked and unknown links omit this notice. The policy link appears only when `legalDocuments` is enabled and the URL is available.
- D16 HMAC secrets have key versions; old keys stay readable.
- D17 Dietary text lives only in `DietaryNote` (CHECK: text requires consent). History and activity log store "changed". Section permission `dietary`, off by default for helpers. Withdrawal is on the guest page at any time, deadline or not, in P1. Couple-entered notes need the same attestation. Exports containing it are marked and expire in 24 h at most. When consent is withdrawn, a note is removed by anyone (with its guest or household too) or retention clears it, every stored export of that wedding that can contain diets is deleted at once: rows marked, files removed from storage, retried by the cleanup scan as in `privacy/erase.ts`. An export being made checks its notes again before it is stored.
- D18 Mutations use `fetch` (with `keepalive` for the open beacon), never native form posts or sendBeacon: under `no-referrer` Origin becomes `null`. Origin is compared with configured origins.
- D19 Rate limits: client IP travels from Next to the API in a header authenticated by an internal secret; failures are throttled strictly, successes generously (venue Wi-Fi, NAT); the finder also has a per-slug cap.
- D20 Guest links and QR codes always use the canonical host; studio subdomain only brands the cabinet and login, so downgrade cannot break printed codes. `__Host-` cookies in production.

### Floor
- D21 Every floor or seating transaction first locks the FloorPlan row `FOR UPDATE`, validates, then bumps `revision`. This closes shrink-versus-seat races and keeps the feed gapless.
- D22 The element's last-touch `revision` is its `If-Match` value; no separate version. Revisions only grow, restore included. Seating does not touch element revisions.
- D23 `/changes?since` returns touched elements (tombstones too), assignments and rules changed since, with tombstones for removals.
- D24 `POST …/seating/batch` is atomic `{expectedRevision?, ops[]}`: family seating, swap, autoseat apply. Each op carries the guest's expected current seat; a stale one gives 409 with the current state.
- D25 `SeatAssignment {elementId?, seatIndex?, displacedFromElementId, displacedFromSeatIndex, displacedFromLabel}`; CHECK both null or both set. Undo restores the same element id and reseats displaced guests when seats are free. Undo entries for elements changed by somebody else are dropped.
- D26 Quotas (5 tables, AI generations, active weddings) are checked or reserved under a lock. Data over the limit after a downgrade is read-only, never deleted.

### Jobs, billing, content
- D27 `NotificationLog {key unique, status pending|sent, leaseUntil}`; key includes the target date; thresholds already past at creation are skipped; provider idempotency key is passed.
- D28 Webhook event and its effect commit together; subscription changes apply only if newer than `lastProviderEventAt`; grants are idempotent by checkout or subscription id.
- D29 Uploads are re-encoded to raster (sharp), only `https:` external links, CSV/XLSX cells starting with `= + - @` are escaped, PDF pages have network blocked.
- D30 Token masking covers API logs, Next, reverse proxy, Sentry and job payloads. A backup restore replays the deletion journal.
- D31 DST: a non-existing local time moves forward, a repeated one takes the first occurrence.
- D32 Team invites are single use, expire in 14 days and must be accepted by an account with the same verified email.

### Load
- D33 Writes take a place in memory before a database connection (`common/write-admission.ts`, a global interceptor after the guards): 3 at a time per signed-in person or guest household, up to 250 more waiting in order, then 429 with `retryAfter: 2`. Routes marked `@BulkWrite()`, those working on a whole guest list, hall plan or wedding, also share 4 places across all accounts (64 waiting, at most 3 per person), so reads, sign-in, guests' answers and ordinary saves always find a connection. A route that takes a list carries a rule and is a bulk write only above the largest ordinary action (`ORDINARY` in `common/bulk-write.ts`): seat changes above every seat of the largest table (200), element moves above a group of tables (50), guest and delivery rows above one household's people (30); the hall plan sends single seat changes and small moves through these routes. The person's place is taken first, then the shared one, then the heavy-work queue, so the order never inverts, and a person's fourth bulk write waits in their own line. Uploads take theirs after Multer has read the body, only on routes that carry `boundedUpload()`; a multipart write to any other route counts like every other write; a write whose browser left while waiting never starts; a place comes back when the handler ends. Public routes, webhooks and the worker are not counted.

### Work split
- P0a: tooling, db, core, API foundation, worker, providers, seed. P0b: web shell, primitives, auth pages, i18n (starts after P0d). P0 pre-registers empty Nest modules, queues, contract files, message namespaces and navigation entries for all packages and installs their dependencies, so parallel packages do not edit shared files.
- P3a: templates, wedding site, AI helper, gift block. P3b: delivery, reminders, split and merge, change feed (takes over `guests invites rsvp` after P1).
- P5 also owns web `print budget timeline find t`; P6 owns web `billing`, privacy settings and landing. Settings has one folder per section.
