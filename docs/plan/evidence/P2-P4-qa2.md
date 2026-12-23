# Hall editor and studio cabinet: independent live check, round 2

Verdict: editor FAIL, studio FAIL. System and slop PASS; interaction, accessibility, visual FAIL.

Round 1: editor findings fixed except 5 (selected table, see C), 10 (Duplicate keeps the number, by the brief, now with a warning) and faint strokes. Studio findings fixed except 13 (a removed member still sees "page not found").

- A Critical. Typed fields (table number, size, hall width): start typing, the partner changes the value, press Enter: theirs is overwritten silently. Snapshot the value when the draft starts (`number-field.tsx`, `context-bar.tsx`).
- B Critical. WebKit on iPhone and iPad (emulated): tapping a guest does nothing, the click reports `pointerType` "mouse" (`guest-row.tsx`). Remember the pointerdown type.
- C High. A selected table's handles win over its chairs: dragging the top guest resized the table to 520 cm and 27 seats; at 53 % four chairs do not open; on tablets the first tap makes them dead.
- D High. Editor and hall template: offline, change, Back, "Вийти": a browser error page, the change is lost although the dialog promises otherwise.
- E Medium-high. Banquet end seats: 11 seats become 26, undo gives 24, the partner's count is overwritten silently. Send and record `seatCount`.
- F Medium. A refused delete still offers undo, which reverts an unrelated earlier move.
- G Medium. Focus falls to `body` after restoring a version, opening or dismissing autoseat, deleting from the context bar; Ctrl+Z is ignored on the context-bar checkbox.
- H Low. Household names cut at 1440, shape select cut at 768, overlap chips collide, uk mixes "зала" and "зал".
- I Low. Saving a brand logo drops focus.

Not checked: screen reader, a real iOS device, performance.
