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

- Hall plan names no longer collide: per table full names, then smaller, then seat numbers with a
  legend beside the plan (`packages/core/src/print/plan-labels.ts`).
- Table card spacing; zone caption names the city; colours come from the site templates; PNGs in
  `design/print` regenerated.
- Unwrappable text no longer shrinks the PDF, so the plan stays 1:100.
- Tables are keyed by element id in kitchen summary, CSV, place cards and plan.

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
- The cabinet never receives `finderSlug`, so the print page cannot link to `/find`.
- No billing page exists to link from plan locks.
- The D11 warning appears on the print page only (seating access needed), not in finder settings.
- Retrying a failed export uses the current form options; the export does not store them.
- Seen, not in this package: the cabinet header link is 40 px high on phones (target is 44).
- Closing a form dialog with Escape discards input, as elsewhere in the cabinet.
- Not tried: WebKit, a real phone, a real printer.
