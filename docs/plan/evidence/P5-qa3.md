# P5 print, budget, timeline, finder: independent live check, round 3

Verdict: FAIL on new findings. N1 to N8 of round 2 are all fixed. 200 guests: no empty pages, the kitchen summary equals the database, the package is numbered 1 to 44.

- Q1 Medium. Guests: open a seated household, delete, cancel: focus lands on `main`, the panel closes or stays open with focus behind it; the row menu at 360 too. Deleting an unseated household leaves focus on `body`. Probably the optimistic removal in `guests-screen.tsx`.
- Q2 Medium. Table cards: an unbroken surname of 30 letters runs into the next column.
- Q3 Medium. Table cards: a table of 40 gives four identical cards; mark them "1/4" and separate wrapped names.
- Q4 Low. Print page at 1280: the event select overlaps the language select by 38 px.
- Q5 Low. Polish timeline: "Kijów, EEST/EET" beside "GMT+3" for others; one format.
- Q6 Low. Account: ending a session leaves focus on `body`.

Not tested: WebKit, a real printer or phone.
