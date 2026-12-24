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

## Fix round 3 (P5-qa3.md)

- Q1: the guest list no longer removes a row before the server has agreed, so a confirmation that
  is cancelled finds its opener still there. What disappears hands focus on
  (`components/guests/focus.ts`). Walked by keyboard at 360 and 1440-class widths (1280):

| Path | Focus goes to |
| --- | --- |
| Row menu (360): Esc | the menu button |
| Row menu or panel: delete, no seats | the next household (previous for the last) |
| Toast "undo" after one delete | the restored household |
| Row menu, delete seated: cancel or Esc | the menu button |
| Panel, delete seated: cancel or Esc | the panel's Delete button; closing then, the row |
| Delete seated: confirm | the next household |
| Panel opened from the row: close button or Esc | the name in the row |
| Panel opened from a row menu (edit, link): close | the menu button |
| Edit form: cancel or save | the panel's Edit button |
| Edit form, unsaved, Esc: stay / leave | the field / the name in the row |
| Form: remove a person or an added plus-one | "Add person" |
| Replies form: cancel or save | "Enter replies" |
| New household: Esc or cancel | "Add household" |
| New household saved, then close | its row |
| Bulk bar: clear, mark sent | the checkbox of the first ticked household |
| Bulk delete: cancel or Esc / confirm or no seats | the delete button / the next checkbox |
| Toast "undo" after bulk delete | the checkbox of the first restored household |
| Bulk tags and events: Esc or save | the button that opened the dialog |
| Split or merge: cancel or Esc | the button that opened the dialog |
| Split done from the panel | the split button; with one person left, inside the panel |
| Merge done from the panel | the merge button; closing then, the row |
| Split or merge done from the bulk bar | the resulting household's row |
| Deleted list: restore | the next "restore" |
| Link: reissue or revoke cancelled / revoked | the link menu / "Create a new link" |
| Export: Esc or cancel | the Export button |

- Q2, Q3: a card's names share one size, lowered until no word sticks out of its column; a word
  wider than half a card gives the card one column. Cards of one table say "1/4"; names have a
  gap between them. The arch template keeps names narrower, inside its curve.
  `print-layout.test.ts` measures tables of 1 to 60 seats, names of 1 to 60 letters, both
  alphabets, all templates. A word over 30 letters may be broken.
- Q4: the event and language fields may shrink (16 px gap at 1280).
- Q5: `zoneLabel` is always an offset, "GMT+3", in every language.
- Q6: ending a session moves focus to the next "sign out", else to "sign out here".

Not tried: WebKit, a real phone or printer. The Escape key closes an open toast before the panel.

## Fix round 4 (P5-qa4.md, H1–H4)

- H1: the reply to a delete or undo closes only the deleted household's panel and moves focus only
  when what held it is gone (the toast list counts as gone). A confirmation that arrives after the
  person has moved on waits in a toast instead of opening. Bulk delete keeps later ticks and
  disables the other bulk actions while it runs.
- H2: toast actions run once; restores and the bulk delete ignore a second click. A failed or lost
  reply is checked against the list: what is already gone or back is not reported as an error.
- H3: the panel button and the row menu show a pending delete; a failed undo offers a retry.
- H4: the row menu lies above the toasts; the shared toast is unchanged.
- Also: "restore" in the deleted list did nothing for a household that had only lost a guest (the
  API answered 404); it now restores those guests.
- Focus table above is unchanged for these paths, rewalked by keyboard at 360 and 1280.
