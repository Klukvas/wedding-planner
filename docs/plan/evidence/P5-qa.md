# P5 print, budget, timeline, seat finder: independent live check, round 1

Verdict: FAIL (system, interaction, accessibility, visual). Slop PASS.

High
1. Delete confirmations name the object, not the action ("Стаття" on a red button): `budget/dialogs.tsx:101,175,303,437`, `item-dialog.tsx:101`.
2. Hall plan with names mixes two label modes on A3, on A4 1:200 it has neither names nor numbers; names are 4.4 to 5 pt. One mode per plan; if any table does not fit at a readable size, number every seat and print a legend, always on A4.
3. Kitchen summary counts 108 of 120 seated guests: tables with unanswered guests are missing or short, though the plan and place cards include them. Add a per-table "not yet answered" column.

Medium
4. Budget in uk with UAH: the server renders "₴", the browser "грн" (hydration error 418).
5. Dialogs return focus to `body` (fixed centrally in the studio package).
6. Empty budget: 13 empty categories, about 3300 px at 360. Collapse them.
7. A new timeline item at 01:00 defaults to the event day and sorts first. Default to "after midnight" when earlier than the event start.

Low
8. A long table label spills over chairs on the plan.
9. A huge amount gives "check the highlighted fields" with nothing highlighted.
10. Double click makes two exports; rows do not show paper and options.
11. Finder map lacks stage, bar and entrance; the number overflows a thin table.
12. Timeline PDF takes a page per event; the table-card QR is 18 mm; the preview cuts long names.

To connect after the server fixes: `outdated` exports, `finderSlug`, warnings of `GET /finder`, `plan_too_large`, `currency_locked`.

Lighthouse mobile on `/find`, medians of 3, load 5.7 to 6.3: performance 99, accessibility 100, LCP 0.62 s, TBT 126 ms, CLS 0.0003.
Not tested: WebKit, a real phone or printer.
