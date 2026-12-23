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

### Access policy
One pure function `can(actor, wedding, section, action)` in `core/policy`. Sections: `overview guests invitation seating budget timeline print settings billing team`. Every Nest route must carry `@Public()`, `@Authenticated()`, `@WeddingAccess(section, action)`, `@StudioAccess(role)` or `@GuestAccess()`; a test enumerates routes and fails on a missing decorator. The wedding id always comes from the path and nested ids are always looked up scoped by weddingId; a foreign id answers 404.
Ownership rules (unlink, lapsed subscription, archive) are computed by `core/policy` from facts, never stored as copies.

### Tokens
- Household link: `/i/{token}`. The DB may hold only a hash, but the couple must be able to copy the same link again. So token = base62 of 128 bits of `HMAC-SHA256(INVITE_TOKEN_SECRET, tokenId:generation)`; DB stores `sha256(token)`, generation and revokedAt. Reissue bumps generation. The secret lives in env only.
- `/i/{token}` is a route handler: rate limit, exchange for a guest session cookie (per wedding), 303 to `/g/{publicId}`. `/g/*` serves wedding-wide Open Graph without a cookie (so messenger previews work) and a neutral "open your personal link" page. "Opened" is recorded by a client beacon, not by GET, so link previews do not count as opens.
- Timeline share links and consent/unsubscribe links use the same HMAC scheme with different domains. Table finder slug is a random 64+ bit slug.
- Log serializer masks `/i/*`, `/t/*`, `/find/*` and unsubscribe paths.

### Providers (interface, local, real)
`StorageProvider` (filesystem `var/storage` | S3), `MailProvider` (files in `var/mail` | Resend), `PaymentProvider` (fake with a local checkout page and signed webhooks | Creem), `LlmProvider` (deterministic fake | HTTP), `ImageProvider` (generated SVG/PNG placeholder | fal.ai), Sentry no-op without DSN. Selected by env, default local; the app starts with no secret set in dev and test. In production missing secrets fail startup.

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
User, Session, EmailToken, Studio, StudioMember, StudioSubscription, Wedding, WeddingMember (couple|helper + sections), WeddingStudioLink, TeamInvite, Event, Household, HouseholdEventInvite, InviteToken, GuestSession, Guest, EventResponse, ResponseRevision, DietaryNote (separate, consent fields), HouseholdMessage, MenuOption, DeliveryLog, FloorPlan, FloorElement, SeatAssignment, SeatingRule, FloorPlanVersion, HallTemplate, BudgetCategory, BudgetItem, Vendor, VendorPayment, TimelineItem, TimelineShare, StoredFile, ExportJob, AiGeneration, Plan, Payment, WebhookEvent, NotificationPreference, NotificationLog, ActivityLog, DeletionRequest.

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

## 5. Decisions
See the council section below; every decision has a reason.
