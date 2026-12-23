# P1 web, couple cabinet (dev evidence)

Branch `feat/p1-web-couple`, `WP_SLOT=4`, synthetic data (150 guests).

## Built

| Area | Where |
|---|---|
| Wizard `/app/new` | `components/wedding/wizard/`: five steps, draft in `localStorage` per user, live invitation card (side column on desktop, strip on phones) |
| Home | `components/overview/`, `overview/page.tsx`: checklist, per-event meters, latest changes, deadline notice |
| Guests | `components/guests/`, `guests/page.tsx`: table and cards, event tabs and figures, chips and filters, bulk bar, side panel (view, edit, answers), link actions, soft delete with undo |
| Import | `components/guests/import-flow.tsx`, `guests/import/page.tsx` |
| Settings | `settings/wedding` (details, reschedule, deadline, languages), `settings/events` (events, order, menu) |

One change outside the owned paths: `apps/web/src/i18n/messages.ts` lists the two new
namespaces, `events` and `wedding`.

## Checked

- `pnpm lint`, `pnpm typecheck`, `pnpm test` (226 passed), `pnpm build`.
- Production build in Chromium at 360, 768 and 1440: no horizontal scroll (pages and panels),
  axe reports no violations on the screens and dialogs visited.
- uk, pl and en at 360 and 1440; the helper account for no-access and reduced rights.
- Wizard from registration to the new home, back and reload keep the draft.
- Submitted in the browser: import, household add, edit, dietary consent, answers, link
  create, reissue and revoke, every bulk action with undo, event and menu create, edit,
  delete and reorder, wedding details, deadline, languages, reschedule.
- Keyboard: `/`, arrows, `x`, Enter, Escape, focus returns to the row.
- 500 guests, CPU ×4: select 69 ms, chip 34 ms, open panel 142 ms (timed inside the page).
  The list uses `content-visibility`, not virtualisation, so browser find keeps working.

Screenshots and scripts: session scratchpad `p1couple/` (not committed).

## Decisions

- Filters run in the browser with the core `filterHouseholds`, so typing never waits.
- "Without a seat" counts only banquets and events where someone is already seated, matching
  the overview checklist.
- Telegram, WhatsApp and Viber buttons sit beside copy and the system share sheet.

## API gaps and notes

- No bulk "mark sent": the client posts one delivery per household.
- No history per household: the panel filters the last 100 feed entries, so older changes
  of a large wedding are not shown there.
- No split or merge of households (brief, "Изменения после рассылки"); no screen for it.
- No guest list export endpoint; no export button.
- The feed is empty for seeded answers, so "Latest changes" is empty on demo data.
- Text import reads `+1 067 123 45 67` as a phone number and loses the plus-one; the example
  text puts a comma after `+1`.

## Not verified

- WebKit and real phones: native date and time fields, share sheet, Viber scheme.
- Opening Telegram, WhatsApp and Viber for real (the outside request was blocked in tests).
- Screen reader pass.
- Delete confirmations that name seats or answers (only the plain paths were submitted).
- Plan limit and rate limit messages; archived (read-only) wedding.

Outside the owned paths, seen in passing: the skip link, the wedding switcher and the
segmented control are under 44 px on touch; there is no favicon (404).
