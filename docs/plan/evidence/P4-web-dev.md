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

## Gaps in the API

- No subdomain availability endpoint. The form reports "taken" only for a subdomain that already
  shows a brand; anything else is confirmed on save.
- The hall list has no elements, so thumbnails read every template (N+1, up to 100).
- A hall template has no revision: of two people editing the same one, the last save wins.
- `WeddingDto` does not say why a studio can only view (lapsed, team size or plan limit), so the
  wedding notice points to the studio cabinet.
- Dashboard rows have no venue and no seated count, which the render shows; the table has city,
  unseated and not sent.
- No manual archive and no bulk actions beyond CSV export.
- No way to tell a studio that never subscribed from a lapsed one; the web treats "no plan and
  no active weddings" as never subscribed.

## Left open

- The auth layout (not owned) still shows the product wordmark and card on a studio subdomain,
  including for the Brand plan, which drops "powered by".
- Studio brand on guest pages belongs to the guest package; only its preview is here.
- No billing link until that page exists.
- The shell's identity link is 40 px high on phones (existing component, under the 44 px rule);
  so are the hall size fields of the seating editor at 768 px (18 px inputs inside their label).
- The template editor's shortcuts dialog still lists the seating shortcuts.

## Not verified

- WebKit and real phones; screen reader pass.
- Leave studio, transfer confirmation and helper section editing were not submitted.
- Plan limit and rate limit refusals; a second studio in the switcher.
- Not seen in the browser: the unlinked-places line and the `before_template` label. The last two
  edits (unlink title wording, helper query key after removal) were built but not re-screenshotted.
