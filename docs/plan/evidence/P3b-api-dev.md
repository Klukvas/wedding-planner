# P3b (API) and P5 notifications: developer evidence

Scope: invitation delivery, reminders, household split and merge, team notifications, mail
templates. No migrations. Web pages are not part of this package.

## Checks (WP_SLOT=2)

| Command | Result |
| --- | --- |
| `pnpm lint` | pass |
| `pnpm typecheck` | pass |
| `pnpm test` | 22 files, 347 tests pass |
| `pnpm test:api` | 18 files, 184 tests pass (150 before this package) |

New tests: `packages/core/test/delivery.test.ts`, and in `apps/api/test/integration/`:
`delivery`, `reminders`, `notifications`, `households`.

Mail templates were rendered in uk, pl and en (light, dark, 375px) with the preinstalled
Playwright and inspected; no horizontal overflow. Output:
`/tmp/claude-0/s/069090075547/scratchpad/mail/`. Not tried in real mail clients.

## API for the UI

All paths are under `/api/v1`. `W` = `/weddings/{weddingId}`. Schemas live in
`@wp/core/contracts/{delivery,reminders,notifications,guests}`.

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| GET `W/delivery` | invitation read | `?filter=all\|not_sent\|sent\|opened\|answered&purpose=invitation\|reminder` | `sendBoardSchema` |
| POST `W/delivery/mark-sent` | invitation write | `{householdIds, channel, purpose?}` | `bulkMarkResultSchema` |
| POST `W/delivery/email` | invitation write + guests read | `{householdIds, purpose?}` | `sendEmailResultSchema` |
| GET `W/delivery/history` | invitation read | `?householdId&before&limit` | `deliveryHistorySchema` |
| GET `W/reminders` | invitation read | | `reminderBoardSchema` |
| GET `/notifications/preferences` | session | | `notificationPreferencesSchema` |
| PUT `/notifications/preferences` | session | any subset of the fields | same |
| GET `/public/unsubscribe/{token}` | public | | `unsubscribeSchema`; `Accept: text/html` gets 303 to `/unsubscribe/{token}` |
| POST `/public/unsubscribe/{token}` | public, no origin check | ignored | `unsubscribeSchema` (switches off) |
| POST `/public/unsubscribe/{token}/resubscribe` | public, same origin | | `unsubscribeSchema` |
| POST `W/households/{id}/split` | guests write | `{version, guestIds, name?, preferredLocale?, phone?, email?, plusOnesAllowed?}` | `splitResultSchema` |
| POST `W/households/{id}/merge/preview` | guests delete | `{sourceId}` | `mergePreviewResultSchema` |
| POST `W/households/{id}/merge` | guests delete | `{sourceId, version, sourceVersion, name?, preferredLocale?, phone?, email?}` | household |

Notes for the UI:

- The board never creates links. A row has `url`, `text` and `links` only when a link exists and
  the caller may see it; issue missing ones with the existing `W/invite-links`.
- `links.copy` is the whole message with the URL; `links.share` is the `navigator.share` payload.
- Editing the text before sending is client side: rebuild links with `@wp/core/delivery`
  (`channelLinks`).
- In a merge, the household in the path stays; `sourceId` is folded into it. Send back the two
  versions from the preview.
- Pages still needed: `/unsubscribe/{token}` (mails link to it), and the targets of team mails,
  `/app/w/{id}/overview`, `/app/w/{id}/send`, `/app/w/{id}/budget`.
- The team module (P4) sends its invitation with `Mailer.sendTeamInvite(to, locale, data)`.

## Behaviour decided here

- Split: the old link stays with those who remain; the new household gets a link only if the old
  one had a working link. A "together" rule gains the new household; an "apart" rule is cloned
  for it, so the two parts are not separated from each other.
- Merge: working links of both move to the result, withdrawn ones stay withdrawn; open guest
  sessions follow their link. A rule only between the two is removed.
- Reminders and payment notices leave between 10:00 and 21:00 wedding time. A missed scan is
  caught up within those hours.
- Digest: daily at 09:00, or 09/13/17/21 for `few_hours`, wedding time. Dietary changes are not
  reported at all.
- Recipients of team mail: the couple and owners of the linked studio. Helpers get none.
- E-mail sending: 30 calls per hour and 3000 messages per day per wedding; the same household and
  purpose is not sent again within 10 minutes; 5 attempts, then `failed`. A row still queued
  after 24 hours becomes `failed`, because the provider forgets idempotency keys.

## Deviations and limits

- Edited share text is not stored: the schema has no safe place for it (`WeddingSite.content` is
  typed by the site package). Needs a column or table.
- Digest frequency is stored as the preference category `digest_daily`.
- "Bounce-tolerant" covers refusals at send time. Bounces reported later need provider webhooks,
  which do not exist here.
- Older floor plan versions that name a merged household lose that member on restore (floor
  module, not owned).
- Merge has no undo; it is recorded in the activity log.
- Viber's 200 character limit is an assumption, not verified against the app.
- Changed outside owned paths: `packages/core/package.json` (export `./delivery`). The pinned
  list in `routes.test.ts` now includes the one-click unsubscribe route.
