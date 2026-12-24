# P1 server side: weddings, events, guests, invites, RSVP

## API reference

Base `/api/v1`. Types are in `@wp/core/contracts/<area>`; request types end in `Input`, responses in `Dto`
and have a matching zod schema. `W` = `/weddings/:weddingId`, `G` = `/guest/:publicId`.

Common errors, not repeated below. Signed-in routes: `unauthenticated`, `csrf_failed` (mutations),
`forbidden`, `read_only`, `not_found`, `validation_failed` (`details: [{path, message}]`).
Guest routes: `unauthenticated` (no cookie), `link_revoked`, `csrf_failed`, `validation_failed`.
Rate limited routes also answer `unavailable` when Redis is down.
Free text with NUL, control characters (tab and line breaks excepted) or unpaired surrogates is
`validation_failed` with message `invalid_characters`.

### Weddings (`contracts/wedding`)

| Method and path | Body / query | Response | Errors | Access |
|---|---|---|---|---|
| POST `/weddings`, `/studios/:studioId/weddings` | `CreateWeddingInput` (now with `events[]`; `timezone`, `currency` optional) | `WeddingSummaryDto` | `plan_limit_reached` | signed in / studio |
| GET `W/overview` | | `OverviewDto` | | overview read |
| GET `W/settings` | | `WeddingSettingsDto` | | settings read |
| PATCH `W/settings` | `UpdateWeddingInput` (incl. `rsvpDeadline`, null clears) | `WeddingSettingsDto` | `plan_limit_reached` | settings write |
| PATCH `W/date` | `RescheduleWeddingInput` `{date, timezone?}` | `WeddingSettingsDto` | `plan_limit_reached`; `validation_failed` `date_archived` | settings reschedule (works when archived) |

City table and suggestion for the wizard: `CITIES`, `suggestForCity(city, locale)` from `contracts/wedding`.

### Events and menu (`contracts/events`)

| Method and path | Body / query | Response | Errors | Access |
|---|---|---|---|---|
| GET `W/events` | | `EventListDto` | | overview read |
| POST `W/events` | `CreateEventInput` | `EventDto` | `limit_reached` | settings write |
| PATCH `W/events/:eventId` | `UpdateEventInput` | `EventDto` | | settings write |
| PUT `W/events/order` | `{eventIds}` (all of them) | `EventListDto` | `conflict` | settings write |
| DELETE `W/events/:eventId?confirm=true` | | 204 | `confirmation_required` (`EventDeletionImpact` `{answers, seats, households, floorPlan}`) | settings write; guests delete if answers or seats would be lost |
| POST `W/events/:eventId/menu` | `MenuOptionInput` | `MenuOptionDto` | `limit_reached` | settings write |
| PATCH `W/events/:eventId/menu/:optionId` | partial `MenuOptionInput` | `MenuOptionDto` | | settings write |
| DELETE `W/events/:eventId/menu/:optionId?confirm=true` | | 204 | `confirmation_required` (`{answers}`) | settings write |

### Households and guests (`contracts/guests`)

| Method and path | Body / query | Response | Errors | Access |
|---|---|---|---|---|
| GET `W/guests` | `GuestListQuery` | `GuestListDto` | | guests read |
| GET `W/households/:householdId` | | `HouseholdDto` | | guests read |
| POST `W/households` | `CreateHouseholdInput` | `HouseholdDto` | `limit_reached` | guests write |
| PATCH `W/households/:householdId` | `UpdateHouseholdInput` (`version` required) | `HouseholdDto` | `stale_version` (`{household}`), `confirmation_required` (`{seats}`) | guests write |
| DELETE `W/households/:householdId?confirm=true` | | 204 | `confirmation_required` (`{seats, dietaryNotes}`) | guests delete |
| POST `W/households/:householdId/restore` | | `HouseholdDto` | `limit_reached`, `not_found` (merged) | guests write |
| POST `W/households/:householdId/guests` | `CreateGuestInput` | `HouseholdDto` | `limit_reached` | guests write |
| PATCH `W/guests/:guestId` | `UpdateGuestInput` (`householdVersion` required) | `HouseholdDto` | `stale_version` (`{household}`) | guests write |
| DELETE `W/guests/:guestId?confirm=true` | | 204 | `confirmation_required` (`{seats, dietaryNotes}`) | guests delete |
| POST `W/guests/:guestId/restore` | | `HouseholdDto` | `limit_reached`, `not_found` (merged) | guests write |
| POST `W/guests/bulk` | `BulkGuestsInput` (`invite uninvite tags delete restore`) | `BulkResultDto` | `confirmation_required` (delete: `{seats, dietaryNotes}`; uninvite: `{seats}`), `limit_reached`, `not_found` | guests write; `delete` needs guests delete |
| PUT `W/households/:householdId/responses` | `SetResponsesInput` (contracts/rsvp, `householdVersion` required) | `HouseholdDto` | `stale_version` | guests write |
| GET `W/dietary` | | `DietaryListDto` | | dietary read |
| PUT `W/guests/:guestId/dietary` | `DietaryInput` | 204 | `consent_required` | dietary write |
| DELETE `W/guests/:guestId/dietary` | | 204 | | dietary write |

### Import (`contracts/guests`)

| Method and path | Body | Response | Errors | Access |
|---|---|---|---|---|
| POST `W/guests/import/preview` | multipart `file` (CSV, XLSX), or `ImportPreviewInput` `{text}`, or `{importId, mapping, hasHeader}` | `ImportPreviewDto` | `unsupported_file`, `payload_too_large`, `rate_limited`, `not_found` (preview expired) | guests write |
| POST `W/guests/import/commit` | `ImportCommitInput` | `ImportResultDto` | `not_found`, `limit_reached` | guests write |

The preview lives one hour. Repeating a commit answers `repeated: true` and changes nothing.
`issues[].code` values (`IMPORT_ISSUE_CODES`, now with `too_many_plus_ones`: more than 10 companions,
clipped) are not API error codes; the web translates them in its own namespace.

XLSX is read by `guests/xlsx.worker.ts` in a worker thread: only workbook, relations, shared strings and
sheets are unpacked (40 MB of real output, 15 s, 200 000 shared strings, 4 000 000 characters of cells,
otherwise `payload_too_large`). Merges, validations and styles are ignored, so date cells arrive as serial
numbers. The worker heap limit is only a backstop: `--max-old-space-size` in `NODE_OPTIONS` overrides it.

### Links and sending (`contracts/invites`)

| Method and path | Body | Response | Errors | Access |
|---|---|---|---|---|
| GET `W/invite-links` | | `SendListDto` | | invitation read (`url` needs write and guests read; contacts need guests read) |
| POST `W/invite-links` | | `IssueAllResultDto` | | invitation write |
| GET `W/households/:householdId/invite-link` | | `InviteLinkDto` | | invitation read |
| POST `W/households/:householdId/invite-link` | (issue or copy) | `InviteLinkDto` | | invitation write |
| POST `.../invite-link/reissue` | | `InviteLinkDto` | | invitation write |
| DELETE `.../invite-link` | (revoke) | `InviteLinkDto` | | invitation write |
| POST `W/households/:householdId/deliveries` | `MarkSentInput` | `InviteLinkDto` | `link_reissue_required` | invitation write |
| POST `/public/guest-sessions` | `{token}` | `GuestSessionDto` + `Set-Cookie` | `token_invalid`, `link_revoked`, `rate_limited` | public |

For the `/i/{token}` route handler: call with `apiRequest` (it sends Origin and the client address), copy
every `Set-Cookie` to the browser response, answer 303 to `/g/{publicId}`.

### Guest side and feed (`contracts/rsvp`)

| Method and path | Body | Response | Errors | Access |
|---|---|---|---|---|
| GET `/public/weddings/:publicId` | | `PublicWeddingDto` | `not_found`, `rate_limited` | public |
| GET `G` | | `GuestViewDto` | | guest |
| POST `G/opened` | `{householdPublicId}` | 204 | `household_mismatch` | guest |
| PUT `G/rsvp` | `SubmitRsvpInput` | `GuestViewDto` | `stale_version`, `household_mismatch`, `deadline_passed`, `consent_required`, `plus_one_limit`, `limit_reached` (household size), `rate_limited` | guest |
| POST `G/dietary/withdraw` | `WithdrawDietaryInput` | `GuestViewDto` | `stale_version`, `household_mismatch`, `not_found` | guest |
| GET `G/personal-link` | | `PersonalLinkDto` | `unavailable` | guest |
| GET `W/feed?before&limit` | | `FeedDto` | | guests read |
| POST `W/feed/seen` | | 204 | | guests read |

Guest mutations use `api(path, {guest: publicId})`; send the opened beacon with `keepalive`. On
`stale_version` or `household_mismatch`, reload the view. `idempotencyKey`: one per filled form, reused on
retries.

## Behaviour worth knowing

- Cabinet edits of a household or a guest carry the household version the form was filled from
  (`version` on the household, `householdVersion` on a guest). Without it the call is
  `validation_failed`; with an old one it is 409 `stale_version` and `details.household` is the
  current `HouseholdDto`, so the form can show what changed (for example the family's answer)
  and be submitted again. Every successful call returns the new version: chain it when one save
  makes several calls.
- The guest view never returns dietary text, only `hasDietary`, because links get forwarded. An omitted
  `dietary` keeps the stored note.
- Callers without the dietary permission get `hasDietary: null`, and dietary entries are removed from the
  feed and the overview.
- Guests never see `logisticsNote` or the household `note`.
- Erasing dietary text writes a `dietary_withdrawal` row to the deletion journal. A replay must skip notes
  consented after that row's `executedAt`.
- A date correction moves the events held on the old wedding day; events on other days keep their dates.
- Without a reply date, answers stay open until the wedding is archived.
- Children's dishes can be chosen only for non-adults.
- Reissue revokes the old token rows and adds a new one, so old links are recognised as revoked (D12).
- Removing the last guest of a household removes the household; restore brings both back.
- Deleting or uninviting seated guests leaves seat tombstones and bumps the floor plan revision.
- `GuestsService.moveGuest(tx, weddingId, guestId, householdId)` is the only way to move a guest; it has no
  route.
- Lock order and the retrying transaction helper: `apps/api/src/infra/transaction.ts` (see P0a-dev.md).
- Deleting an event locks every household of the wedding and bumps the version of those that saw it.
- Deleting guests erases their dietary notes (journalled); a restore does not bring them back.
- Restoring a household, also in bulk, brings back only the guests who left together with it.
- Contacts and link URLs are returned only to callers with guests access.
- The feed's unread count skips dietary-only entries for callers without the dietary permission.
- A phone written with `+` is accepted when its length fits, even if the numbering table does not know the
  range; the synthetic data uses such ranges.
- Delivery rows only record that the couple sent a link; sending e-mail is not part of this package.
