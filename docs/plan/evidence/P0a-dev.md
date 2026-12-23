# P0a: foundation, map and conventions

## Map
- `config/` (`@wp/config/<file>`): brand, locales, limits, features, plans, fonts (empty whitelist), runtime (slots, ports), paths.
- `packages/core/src` (`@wp/core/<file>`, no root barrel): errors, contracts/<area>, policy, entitlements, time, tokens, password, money, mask, base62, http (cookie and header names).
- `packages/db`: multi-file schema `prisma/schema/`, one migration, `createDb`, `seedPlans`.
- `apps/api/src`: `access/` `common/` `config/env.ts` `infra/` `mail/` `providers/` `modules/<name>/`, `platform.module.ts` (global), `bootstrap.ts`, `main.ts`, `worker.ts`.
- `apps/web/src`: `proxy.ts`, `i18n/`, `lib/api/client.ts` (browser), `lib/server/api.ts` (RSC), `lib/security/`, `app/`.
- `messages/<uk|pl|en>/<namespace>.json`; `scripts/` (dev, services, synthetic).

## Conventions for later packages
Build
- Internal packages are consumed from `dist` (tsc, ESM, `.js` import suffixes). After editing core, db or config run `pnpm build:packages` (`pnpm dev` watches). Root `test`, `test:api`, `typecheck` do it first; bare `vitest` does not.
- Versions are exact. Feature dependencies are already installed; do not add without need.
- No migrations. If one is unavoidable the orchestrator assigns it (D2).

API
- Fill only your `modules/<name>/`; every module is already registered in `modules/index.ts`, loaded by HTTP and worker.
- Every route has one of `@Public @Authenticated @WeddingAccess(section, action) @StudioAccess(role, area, action) @GuestAccess`; unmarked routes are refused and a test enumerates them. Path params `:weddingId`, `:studioId`, guest `:publicId`.
- Context: `@CurrentSession @CurrentWedding @CurrentStudio @CurrentGuest`. Always scope nested ids by the context's wedding id; a foreign id is 404.
- Date correction: action `reschedule` (section `settings` only) stays allowed on an archived wedding, unlike `write`. The wedding update that may change the date of an archived wedding is its own route with `@WeddingAccess('settings', 'reschedule')` and accepts only date and timezone. Any route that writes the date calls `Plans.assertReschedule(tx, weddingId, {date, timezone})` inside the same transaction, before the write (rejects archived target dates, rechecks the active-wedding quota under the owner locks).
- Studio cover: `WeddingStudioLink.fullProvidedAt` records that an active subscription was seen during the link (`Plans.forWedding`, the `studio-cover` scan). A subscription change (P6) and anything that ends a link call `Plans.recordStudioCover(now, studioId, tx)` first; unlinking sets `fullAccessAtUnlink` when `fullProvidedAt` is set.
- Studios are deleted only through `StudiosService.delete` (no route yet): it refuses while billing runs or couple-less weddings are linked; the database refuses a delete that would strand an active link. The route that adds it also removes the studio's stored files.
- Server-rendered calls carry `x-wp-server-render` and do not slide the session; the expiry moves on browser calls, so the web shell should make one (e.g. `GET /auth/me`) on signed-in pages.
- Reminders: `dueReminder(deadline, timezone, deadlineSetAt, householdSentAt, now)` returns at most one.
- Job handlers get `signal` and should pass it to long calls; a handler that ignores it keeps its queue slot.
- Sections checked inside a handler (e.g. `dietary`) use `can()` from `@wp/core/policy` with `context.facts`.
- Input: `@ZodBody/@ZodQuery/@ZodParams(schema)` with schemas in `core/contracts/<area>.ts`. Errors: `throw new AppError(code)`; a new code goes into `core/errors.ts` and all three `errors.json`.
- `@Feature(key)` hides a route behind a flag. `@SkipCsrf` only for body-signed webhooks (a test pins the list).
- Injectables from the global module, no imports needed: tokens `CONFIG DB REDIS LOGGER REPORTER STORAGE MAIL LLM IMAGE PAYMENTS`; classes `Plans` (`forWedding`, `forStudio`, `assertFeature`, `assertWithinLimit`), `ActivityLog.record(entry, tx)`, `RateLimiter`, `Queues`, `JobRegistry`, `CronRegistry`, `Mailer`, `NotificationLease`, `Sessions`, `GuestSessions`.
- Quotas: lock the owning row `FOR UPDATE` inside the transaction, then count (see `weddings.service.ts`).
- Transactions: `transact(db, work)` from `infra/transaction.ts` reruns on write conflicts and deadlocks, so
  `work` has no effects outside the transaction.
- Lock order, everywhere: households (by id), then FloorPlan (by id), then Event. The wedding row, when a
  transaction needs it, comes before all three. Helpers: `lockWedding`, `lockHouseholds`, `lockPlans`,
  `lockEvent` in the same file. Floor and seating code that also touches households (seat guests of a
  family, apply autoseat with household rules) locks the households first and the plan second; a
  transaction holding a FloorPlan lock must not lock a household afterwards.
- Lock first, then read what you decide on: a row read before the lock may have changed or been deleted.
- Free-text input uses `textSchema(max, min)` or `nameSchema` from `contracts/common.ts`; text that is parsed
  from files or pastes goes through `cleanText`.
- Jobs: in `onModuleInit`, `jobs.register('pdf', 'name', handler)`; enqueue with `queues.add`. Personal data or secrets in payloads go through `Sealer` (see `Mailer`). Periodic work: `cron.register('name', scan(now))`, runs every 15 min.
- One-off notifications: `lease.runOnce({key, kind, weddingId}, (idempotencyKey) => ...)`.
- Payment effects (P6): `PaymentWebhooks.register(effect)` runs in the same transaction as the event row. Without effects, events are stored with `processedAt` empty. The fake checkout page lives at web `/app/checkout/{id}` and calls `GET/POST /api/v1/billing/fake/checkouts/{id}[/complete]`; `metadata.userId` must be the buyer.
- AI fake: `FakeLlm.register(task, responder)` for realistic output, otherwise a value is sampled from the zod schema.
- Mail templates: add keys to `mail.json`, extend `Mailer.sendTemplate` / `renderEmail`.
- Logs and Sentry keep of an error only type, code, constraint and stack frames; database error messages are replaced (`common/safe-error.ts`). Log errors as `{ err }`, never interpolate them into the message.
- Production web refuses to start without `INTERNAL_API_SECRET` (32+) and `WEB_ORIGIN` (`lib/security/startup.ts`). Feature flags accept true/false/1/0/on/off; anything else stops startup.
- Logs: never log tokens; add new secret URL shapes to `core/mask.ts` and `lib/security/headers.ts`.
- Tests: `apps/api/test/integration/harness.ts` (`startTestApp`, `client()`, `mailTo`); files run one at a time and each empties the test database.

Web
- Locale: `/{locale}` only for the landing; elsewhere cookie `wp_locale`, then Accept-Language. The switcher sets the cookie (and `PATCH /auth/me` when signed in).
- Root layout sends the browser only `common errors nav`. A section with client components wraps them in `<ClientMessages namespaces={['guests']}>`. Server components use `getTranslations`.
- Browser calls: `api<T>('/path', {method, body, guest})`, failures are `ApiError` with `code` = key in `errors`. Never a native form post (D18).
- Server calls: `apiGet`, `apiRequest`, `getMe` (forward cookies and client address; add Origin on writes).
- CSP is strict: nonced scripts, no external origins. Inline `<script>`/`<style>` need the `x-nonce` request header; style attributes are allowed. Every page renders dynamically.
- No navigation config and no design tokens yet: they belong to the web shell package (`src/components`, `src/styles`, import tokens from `app/globals.css`).

Data
- `SeatAssignment.elementId` is `NO ACTION`: deleting a table or plan with seats fails; unseat (displacedFrom) first. Event and wedding deletion cascade.
- Demo ids are `syn-*`; password and users in README. `couple@` owns the paid 150-guest wedding.

## Decisions taken here
- tsc-built ESM packages (Nest 12 is ESM only). LLM client is provider-neutral: URL, model, extra headers from env.
- Studio yearly price = 10 x monthly (assumption), sold only with `FEATURE_ANNUAL_BILLING`. No EUR couple price.
- Banquet tables in synthetic data use `shapeParams {modules: 2}`; P2 owns the shape contract.

## Schema walk-through of the brief
Guests and filters, split/merge, change feed, site and templates, AI cache and quota, links and delivery, consent, floor, rules, versions, halls, PDF jobs, finder, gift, budget, timeline share, branding, notification preferences and digests, billing, retention and deletion all have fields or are derived. Not exercised by any code yet beyond auth, weddings, studios, plans and webhooks.

## Open points for later packages
- P6: a production image needs `pnpm-workspace.yaml` and `messages/` beside the API (root is located by that file); web must sit behind a reverse proxy that appends `X-Forwarded-For`.
- P6: review link/unlink cycling as a way to keep Full without a subscription.
- `apps/api` uses pino-http; Sentry is a no-op without DSN. Web has no Sentry yet.
