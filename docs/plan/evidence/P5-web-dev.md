# P5 web: print, budget, day timeline, table finder

Web paths are under `apps/web/src`.

## Built

- `app/app/w/[id]/print`, `components/print`: document, event, language, paper, names, allergies
  and QR choices; scale and sheet count; schematic preview; progress, download, failure with its
  cause, retry, delete; plan locks; warning for duplicate or missing table numbers (D11).
- `app/app/w/[id]/budget`, `components/budget`: totals and over-budget state, categories, costs,
  vendors with contacts and contract file, payments with due dates.
- `app/app/w/[id]/timeline`, `components/timeline`: items per event, reorder by buttons and
  Alt+arrows, overlap warnings, zone with city, share links, PDF.
- `app/find/[slug]`, `components/finder`: three closed states, search, choice between namesakes,
  hall with the table highlighted, studio brand. Language travels in `?lang=`; no cookie is set.
- `app/t/[token]`: current and next items by the viewer's clock, revoked and unknown links, print.

## Print fixes

- Hall plan names no longer collide (`packages/core/src/print/plan-labels.ts`).
- Table card spacing; zone caption names the city; colours come from the site templates; PNGs in
  `design/print` regenerated.
- Unwrappable text no longer shrinks the PDF, so the plan stays 1:100.
- Tables are keyed by element id in kitchen summary, CSV, place cards and plan.

## Fix round 1 (P5-qa.md; finding 5 is fixed on another branch)

- A plan has one label mode: every name (7 pt, else 6 pt; full, else "First L.") or a number at
  every seat and a legend of all tables, beside the drawing when it fits, else on its own pages.
  Minimum 6 pt. On the demo hall that means numbers on A3 and A4.
- Kitchen: a "not yet answered" column per table and in the totals, PDF and CSV; 108 + 37 = 145,
  and the tables carry all 120 seated.
- Currency text comes from our own table (`apps/web/src/lib/format.ts`), not from ICU.
- Delete buttons name the action; empty categories are folded; 01:00 defaults to after midnight;
  an over-limit amount is named under its field.
- A repeated request returns the export already being made. Rows show language, paper and
  options; an outdated file says so and can be made again with the same options.
- Finder map has stage, bar, dance floor, columns and entrance. The model has no entrance element:
  it is a plan label that reads as one; no other written text is sent.
- Day plan flows events on one sheet run; table-card QR is 24 mm; preview wraps long names.
- Connected: `outdated`, `finderSlug`, finder table warnings, `plan_too_large`; `currency_locked`
  shows through the common error message.
- The demo seed has budget, vendors, payments and a day plan (`scripts/synthetic/planning.ts`).
- Checks: lint, typecheck, `pnpm test` (572), `pnpm test:api` for print, finder, budget, timeline,
  guest-data (75), build; axe clean on print, budget, timeline and finder at 360, 768, 1440.

## Fix round 2 (P5-qa2.md)

- N1: Radix re-attaches a dialog's content ref on later renders, so the form re-read its opener while
  the confirmation was open. The opener is now read once per content element, and the watcher of a
  vanished opener stands back when the whole dialog around it closed.
- N2: entrance list names are 12.5 down to 11 pt; longer ones wrap to two lines in a taller row,
  on the baseline of the table number.
- N3: table cards use two columns from seven names and give crowded cards more room; names stay at
  8 pt or more. A table too large for one card gets a second card with the same number.
- N4: the preview sets first name and surname apart and shrinks long ones.
- N5: an older file offers nothing once a later one with the same options is made or being made.
- N6: the screens say "after midnight", as the PDF does.
- N7: the package numbers every page in one run; its sheets give up a 6 mm strip for it.
- N8: the demo seed unlinks weddings from the demo studio before removing it.

## Checks

lint, typecheck, `pnpm test` (515), `pnpm build`, `pnpm test:api print` (20). Production build on
slot 2 with the worker: a restaurant package of 32 A3 pages was created and downloaded. Screens at
360, 768 and 1440 in uk, plus pl and en at 360; axe 4.14 without violations on the screens shot;
`/find` and `/t` send `noindex` and set no cookie. Script weight on `/find` is 175 KB compressed,
the same as its not-found page, so it is the app baseline.

## Deviations and gaps

- The plan is not rendered as a separate PDF: there is no PDF merge dependency. Flow pages wrap
  and clip instead, and a test measures the plan's walls.
- `apps/api/src/modules/print/data.ts` does not pass `timezone` to the timeline document, so real
  exports still print the offset without the city.
- The API has no manual plan scale and no per-export theme.
- No billing page exists to link from plan locks.
- The D11 warning appears on the print page only, not in finder settings.
- A new timeline item moves to after midnight only when its time is both before the event's start
  and before 06:00, so that morning preparations stay on the day.
- Server emails and the pricing page still format money through ICU.
- Seen, not in this package: the cabinet header link is 40 px high on phones (target is 44).
- Closing a form dialog with Escape discards input, as elsewhere in the cabinet.
- Not tried: WebKit, a real phone, a real printer.
