# P4 web: studios and access (dev evidence)

Branch `feat/p4-web`, `WP_SLOT=6`, synthetic data. Not committed.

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

Hall editor mount: assign `HallEditor` in `components/studio/halls/editor-mount.ts`
(`{ studioId, hall }`, saving through `PATCH /studios/{id}/halls/{hallId}`). Until then there is
no "edit" action and `/studio/halls/{id}` answers 404.

## Changes outside the owned paths

- `components/shell/cabinet-shell.tsx`: optional `credit` slot at the sidebar foot.
- `i18n/messages.ts`: namespace `access`.
- `messages/*/settings.json`: `access.tab`.
- `app/app/w/[id]/layout.tsx`: studio brand, and a notice for a studio whose subscription lapsed.
- `app/(auth)/login/page.tsx`: the brand on a subdomain (there is no `app/login/`).
- `app/studio/`: cabinet pages moved into the `(cabinet)` route group so that onboarding stands
  outside the shell.

## Checked

- `pnpm lint`, `pnpm typecheck`, `pnpm test` (393 passed), `pnpm build`.
- Production build in Chromium at 360, 768 and 1440: no horizontal scroll, axe without
  violations on the screens and dialogs visited. uk on all; pl at 1440 and en at 360 on the
  studio screens; join also in pl and en.
- In the browser: register, verify and accept (couple, studio member, studio link), wrong
  account, used, expired and unknown links, helper and organiser invites, unlink, template
  create, save from wedding, apply with confirmation, duplicate and delete, new wedding,
  duplicate, CSV of selected, logo upload, accent, subdomain, branded login, lapsed, never
  subscribed and archived states (set in the dev database).

Screenshots and scripts: session scratchpad `p4web/` (not committed).

## Gaps in the API

- No subdomain availability endpoint. The form reports "taken" only for a subdomain that already
  shows a brand; anything else is confirmed on save.
- The hall list has no elements, so thumbnails read every template (N+1, up to 100).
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
- The shell's identity link is 40 px high on phones (existing component, under the 44 px rule).

## Not verified

- WebKit and real phones; screen reader pass.
- Leave studio, transfer confirmation and helper section editing were not submitted.
- Plan limit and rate limit refusals; a second studio in the switcher.
