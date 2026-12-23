# P4 (API): developer evidence

Scope: studios, team, hall templates, brand, ownership. No migrations. Web pages are not part
of this package.

## Checks (WP_SLOT=1, databases recreated first)

| Command | Result |
| --- | --- |
| `pnpm lint` | pass |
| `pnpm typecheck` | pass |
| `pnpm test` | 23 files, 380 tests pass |
| `pnpm test:api` | 23 files, 244 tests pass (18 files, 195 tests before this package) |

New tests: `packages/core/test/brand.test.ts`, a case in `policy.test.ts`, and in
`apps/api/test/integration/`: `matrix` (access over HTTP), `team`, `studios`, `halls`, `brand`.

## API for the UI

All paths are under `/api/v1`. `S` = `/studios/{studioId}`, `W` = `/weddings/{weddingId}`.
Schemas and DTOs live in `@wp/core/contracts/{studio,team,halls,wedding}`.

### Studio

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| POST `/studios` | signed in | `{name, isVenue}` | `StudioDto` |
| GET `S` | member | | `StudioDto` (plan, usage) |
| PATCH `S` | owner | any of `{name, isVenue, locale, contactEmail, contactPhone, website}` | `StudioDto` |
| GET `S/weddings` | member | `?q&status=current\|all\|active\|archived\|read_only&attention=true&sort=date\|name\|answered\|unseated\|not_sent\|created&dir&page&pageSize` | `StudioDashboardDto` |
| GET `S/weddings/export` | member | same filters, or `?ids=a,b` | CSV file |
| POST `S/weddings` | member | wedding wizard body, optional `hallTemplateId` | `WeddingSummaryDto` |
| POST `S/weddings/{id}/duplicate` | member | `{partner1Name, partner2Name, date}` | `WeddingSummaryDto` |

### Studio team

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| GET `S/team` | member | | `StudioTeamDto` |
| POST `S/team/invites` | owner | `{email}` | `InviteDto` |
| POST `S/team/invites/{id}/resend` | owner | | `InviteDto` |
| DELETE `S/team/invites/{id}` | owner | | 204 |
| DELETE `S/team/members/{id}` | owner | | 204 |
| DELETE `S/team/me` | member, not the owner | | 204 |
| POST `S/team/transfer` | owner | `{memberId}` | 204 |

### Wedding team and organiser

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| GET `W/team` | team read | | `WeddingTeamDto` (`can.*` drives the buttons) |
| POST `W/team/invites` | team write | `{kind:'couple'\|'studio_link', email}` or `{kind:'helper', email, sections}` | `InviteDto` |
| POST `W/team/invites/{id}/resend` | team write | | `InviteDto` |
| DELETE `W/team/invites/{id}` | team delete | | 204 |
| PATCH `W/team/members/{id}` | team write, helpers only | `{sections}` | `WeddingTeamDto` |
| DELETE `W/team/members/{id}` | team delete | | 204 |
| DELETE `W/team/me` | any member | | 204 |
| DELETE `W/studio` | couple or studio owner | `?confirm=true` | `UnlinkConsequencesDto` |
| POST `/team-invites/preview` | public | `{token}` | `InvitePreviewDto` (masked address) |
| POST `/team-invites/accept` | signed in | `{token, studioId?}` | `AcceptInviteDto` |

The mailed link is `{web}/join/{token}`; the web needs that page. Call preview, let the person
register or sign in and confirm their address, then accept. Without `confirm=true`, DELETE
`W/studio` answers 409 `confirmation_required` with `UnlinkConsequencesDto` in `details`.

### Hall templates (Pro and Brand)

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| GET `S/halls`, GET `S/halls/{id}` | member | | `{halls: HallSummaryDto[]}`, `HallDto` |
| POST `S/halls` | member | `createHallSchema` | `HallDto` |
| PATCH `S/halls/{id}` | member | `updateHallSchema` | `HallDto` |
| DELETE `S/halls/{id}` | member | | 204 |
| POST `S/halls/from-plan` | member | `{name, weddingId, eventId}` | `HallDto` |
| POST `S/halls/{id}/apply` | member | `{weddingId, eventId}`, `?confirm=true` | `ApplyHallDto` |

`apply` on a plan that has elements answers 409 `confirmation_required`
(`details: {elements, seats}`); confirmed, seated guests go to the displaced list.

### Brand

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| GET `S/brand` | member | | `StudioBrandDto` |
| PATCH `S/brand` | owner | `{accentColor?, subdomain?}`, null clears | `StudioBrandDto` |
| PUT `S/brand/logo` | owner | multipart `file`: PNG, JPEG or WEBP up to 2 MB | `StudioBrandDto` |
| DELETE `S/brand/logo` | owner | | `StudioBrandDto` |
| GET `/public/brand/{subdomain}` | public | | `BrandDto` (neutral when unknown) |
| GET `/public/brand-logos/{fileId}` | public | | PNG |

`WeddingDto` now has `studio: {id, name} | null` and `brand: BrandDto`; `GuestViewDto` and
`PublicWeddingDto` have `brand`. Use `brand` as given: it already reflects plan and lapse. A low
contrast accent is refused with `details[0] = {path:'accentColor', message:'low_contrast',
suggestion}`; `checkAccent` from `@wp/core/brand/color` gives the same answer in the browser.

### Errors

| Code | When (`details.reason` or `details.name`) |
| --- | --- |
| `email_not_verified` | inviting or accepting without a confirmed address |
| `invite_email_mismatch` | signed in with another address; the invitation is not used up |
| `token_invalid` (410) | `unknown`, `used`, `revoked`, `expired` |
| `conflict` | `already_member`, `already_linked`, `couple_full`, `studio_required`, `owner`, `last_couple`, `no_couple` |
| `limit_reached` | partners (2) or helpers (20) of a wedding |
| `plan_limit_reached` | `weddings`, `team`, `halls` |
| `feature_unavailable`, `read_only`, `subdomain_taken`, `unsupported_file`, `payload_too_large` | as named |

## Decisions

- Unlinking removes the helpers whose latest accepted invitation was the studio's, and revokes
  the studio's open invitations. The couple's helpers stay.
- Open invitations count against team, partner and helper limits. Inviting the same address
  again renews the invitation, so only the latest link works.
- The studio invites a partner only while the wedding has none; after that the couple does.
- A lapsed owner can still remove team members and revoke studio team invitations
  (`decideStudio`), and either side can still unlink.
- Brand is shown only while an active plan includes it; stored settings survive a lapse.
- Duplicating copies settings, events, menus, hall elements and the design; no guests, answers,
  texts, photos or gift details.
- Logos are accepted by file signature and always re-encoded to a PNG within 640x320.

## Deviations

- Edited outside the owned paths: `contracts/rsvp.ts`, `modules/rsvp/{rsvp.service,
  guest.controller,guest-view}.ts` (brand in guest payloads), `mail/{mailer,messages,
  templates}.ts` (two invitation letters).
- Assigning a studio member to a wedding is not built: the schema has no place for it and this
  package adds no migrations.
- "Archive view" is the `status=archived` filter; there is no manual archiving.

## Open points

- The full plan's grace after unlinking follows the wedding date, so a couple who moves the date
  moves the grace with it.
- A studio that downgrades keeps members above the new team size; only new ones are refused.
- Applying a template does not save a plan version first.
- The guest finder has no API yet, so its behaviour on lapse is untested; it must not depend on
  the studio subscription.
- The dashboard filters and sorts in memory: fine for hundreds of weddings, not for many
  thousands.
