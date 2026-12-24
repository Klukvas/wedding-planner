# P5 print, budget, timeline, finder: independent live check, round 2

Verdict: FAIL (interaction, accessibility): one old finding is partly fixed. System, slop, visual PASS. axe 0 violations at 360/768/1440 in three languages. Kitchen totals match the database on 200 guests.

- N1 Medium. Budget and timeline: open an item, Delete, cancel the confirmation, close the form: focus lands on `main` instead of the row. Probably `useFocusReturn` in `components/ui/dialog.tsx` re-reads the opener.
- N2 Medium. Entrance list: names over 30 characters print at 9 pt against 12.5 pt and off the baseline.
- N3 Low. Table cards: ten long names shrink to about 6 pt.
- N4 Low. Place card preview breaks a surname inside the word.
- N5 Low. An outdated file still offers a new one after its replacement exists.
- N6 Low. "Наступний день" on the screen, "після півночі" in the PDF.
- N7 Low. Page numbers restart in each part of the restaurant package.
- N8 Low, development. `seed:demo` fails on a second run if the demo studio has a wedding made in the app.

Not tested: WebKit, a real phone or printer.
