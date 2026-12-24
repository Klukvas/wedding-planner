# P4 web: studios and access (dev evidence)

Branch `feat/p4-web`, `WP_SLOT=6`, synthetic data. First pass committed as a WIP and merged with
`feat/initial-build`; the states and the hall editor below are not committed.

## Built

| Area | Where |
|---|---|
| Studio onboarding `/studio/start` | `components/studio/start-form.tsx` |
| Dashboard `/studio/weddings` | `components/studio/dashboard/`: table and cards, search, sort, status tabs, attention filter and list, bulk selection, CSV, duplicate, invite couple, `/`, arrows, `x` |
| New wedding `/studio/weddings/new` | `components/studio/new-wedding-form.tsx`: compact form, hall template, quota, invite the couple after |
| Hall templates `/studio/halls` | `components/studio/halls/`: SVG thumbnails from core `describeElement`, create (even rows of round tables), rename, duplicate, delete, save from wedding, apply with consequences |
| Brand `/studio/brand` | `components/studio/brand/`: logo, accent with contrast verdict and suggestion, subdomain, live preview, plan gate |
| Team `/studio/team` | `components/studio/team/`: members, invites, limit, remove, transfer, leave |
| Access `/app/w/{id}/settings/access` | `components/access/`: partner, helpers with sections, organiser, pending invites, unlink dialog, leave; helpers see their own access |
| Join `/join/{token}` | `components/access/join/`: signed out (register or sign in in place), unverified, wrong account, ready, studio choice, dead links; noindex, no-referrer |
| Brand in the couple's frame | `app/app/w/[id]/layout.tsx` with `components/access/brand-theme.tsx` |
| Brand on a studio subdomain | `/login` |

## After the studios review merge

| State | What the web does |
|---|---|
| Member above the team size | Cabinet banner, no create or edit actions, "view only" badge in the team; leaving stays possible |
| Weddings over the plan limit | Dashboard banner and "over the limit" badge; the wedding says the studio can only view, the couple edits |
| Places held after unlinking | "Including unlinked: N" under the plan usage |
| 72 h unlink hold | The couple reads from when the organiser can be removed (wedding time zone) |
| Unlink consequences | Number of live guest links, option to replace them, count of new links |
| Removing a member | The helpers they invited are listed, with a choice to revoke them |
| Couple's own helpers | A studio cannot change their sections; re-inviting with other sections is explained |
| Apply template over seated guests | The dialog says a plan version is saved first; label for `before_template` |

Hall template editor at `/studio/halls/{id}`: the seating `Editor` over
`components/studio/halls/template-adapter.ts`, which keeps ids and revisions in the browser and
saves the whole hall through `PATCH`. View only without a subscription, a team place or the
feature. Loaded elements get ids from their position, so the server and browser renders match.

## Changes outside the owned paths

- `components/shell/cabinet-shell.tsx`: optional `credit` slot at the sidebar foot.
- `i18n/messages.ts`: namespace `access`.
- `messages/*/settings.json`: `access.tab`.
- `app/app/w/[id]/layout.tsx`: studio brand, and a notice for a studio that can only view.
- `app/(auth)/login/page.tsx`: the brand on a subdomain (there is no `app/login/`).
- `components/seating/`: for a plan without guests (no `seating` in the adapter) no event choice,
  seated counter, seating, chair legend or list hint; `Editor` takes `hints` to replace two texts;
  the view-only table list is focusable so the keyboard can scroll it.
- `messages/*/seating.json`: `versions.reasons.before_template`.
- `lib/format.ts`: `momentIn`.
- `test/hall-adapter.test.ts`: every kind of change saves a body the server contract accepts, and
  a refused save goes back to what was saved.
- `app/studio/`: cabinet pages moved into the `(cabinet)` route group so that onboarding stands
  outside the shell.

## Checked

- `pnpm lint`, `pnpm typecheck`, `pnpm test` (437 passed), `pnpm build`.
- Production build in Chromium at 360, 768 and 1440: no horizontal scroll, axe without
  violations on the screens and dialogs visited. uk on all; pl at 1440 and en at 360 on the
  studio screens; join also in pl and en.
- In the browser: register, verify and accept (couple, studio member, studio link), wrong
  account, used, expired and unknown links, helper and organiser invites, unlink, template
  create, save from wedding, apply with confirmation, duplicate and delete, new wedding,
  duplicate, CSV of selected, logo upload, accent, subdomain, branded login, lapsed, never
  subscribed and archived states (set in the dev database).

- After the merge, on recreated slot 6 databases: template edit, delete, undo, quick layout and
  reload at 1440; editor at 768 and 360; view-only editor; seating of a couple's wedding at three
  widths; member over the team size; weddings over the limit; hold; refused re-invite; removal
  with revocation; unlink with new guest links; lapsed studio. States were forced by editing the
  subscription and plan rows of the dev database.

Screenshots and scripts: session scratchpad `p4web/` (not committed).

## Fix round 1 (QA `P4-qa.md`)

Branch `fix/p4-web`, slot 6 databases recreated. Each fix started from a failing test or a browser
reproduction. Finding 6 (billing) and the guest pages of finding 3 belong to other packages.

| Finding | Change |
|---|---|
| 1, 2 | `HallTemplate.revision`; `PATCH` and `DELETE` need `If-Match` under a row lock (`stale_version` with the current hall). The editor loads the hall in the browser after the departing editor's saves settle; on 409 it says so and reloads |
| 3 | Public payload covered by tests (logo readable by guests, name, colour, no watermark); the preview shows the neutral look when the plan or a lapse hides the brand |
| 4 | Creating a wedding invalidates the dashboard list |
| 5 | `ui/dialog.tsx`: focus goes back to the opener, else to `main`, and follows an opener removed later |
| 7 | Filters start from the address |
| 8 | Long names wrap on the dashboard, attention list, hall names and studio mark |
| 9 | `POST S/weddings/archive {ids, archived}`, row and bulk actions, undo |
| 10 | Studio subdomain: studio mark and name on all sign-in pages; product credit only if `poweredBy` |
| 12 | Row padding, 44 px identity link |
| 13 | Blocked "new wedding" shows no form; past date error on its field; a removed member is told why |
| 14 | A `localhost` brand domain accepts `*.localhost` origins on the web port |
| 15 | `GET S/brand/availability`; `GET S/halls?elements=true&limit=`; the view-only notice names lapse, team size or plan limit |

Migration `20261224090000_hall_revision_studio_archive` only adds columns
(`HallTemplate.revision`, `WeddingStudioLink.archivedAt`).

Decisions:

- Manual archive is filing only: it frees no plan place and changes nobody's access. Weddings
  archived by date cannot be restored by hand.
- The revision rules apply to the template API as a whole, so rename and delete from the list
  refuse a stale list too.

Needed outside this package:

- Finding 11, `components/seating/top-bar.tsx`: a long title squeezes the save state. Pass
  `className="shrink-0 max-md:hidden"` to `<SaveStatus>`.
- `ui/sheet.tsx` does not use the new focus return.
- The couple's overview widens at 360 px with a long unbroken city name.

Finding 12, clipped tab label: not reproduced at 360. The settings tab strip scrolls sideways by
design. Still 18 px high: the hall size inputs of the seating editor at 768 px.

Checked: `pnpm lint`, `pnpm typecheck`, `pnpm test` (526), `pnpm test:api` (401), `pnpm build`;
Chromium at 360, 768 and 1440 with axe (only `region` on open dropdown menus). Screenshots and
scripts: session scratchpad `p4fix/`. The access matrix has no probes for the two new routes;
`studios` and `brand` tests cover them. WebKit, screen readers and switching between two studios
remain unverified.

## Gaps in the API

- Dashboard rows have no venue and no seated count, which the render shows; the table has city,
  unseated and not sent.
- No way to tell a studio that never subscribed from a lapsed one; the web treats "no plan and
  no active weddings" as never subscribed.

## Left open

- Studio brand on guest pages belongs to the guest package; only its preview is here.
- No billing link until that page exists.
- The template editor's shortcuts dialog still lists the seating shortcuts.

## Not verified

- WebKit and real phones; screen reader pass.
- Leave studio, transfer confirmation and helper section editing were not submitted.
- Plan limit and rate limit refusals; a second studio in the switcher.
- Not seen in the browser: the unlinked-places line and the `before_template` label.
