# Hall editor and studio cabinet: independent live check, round 3

Verdict: studio PASS, editor FAIL. System, accessibility, slop, visual PASS; interaction FAIL. All findings of round 2 are fixed. Random run: 19 runs, 27 minutes, no silent loss, blind overwrite or divergence.

- R1 High. Server outage (stopped API, 502, 503): the banner promises to save later, after the restart both moved tables snap back with "something went wrong". `engine.ts` `deliver` retries only network errors, `pull` treats 5xx as offline.
- R2 Medium-high. Move table 2, then table 1; the partner renames table 1; Ctrl+Z moves table 2 back silently. `theirs()` forgets the whole history of the element.
- R3 Medium. Tablets: with a table selected, delete is off screen and nothing shows that the bar scrolls. Pin the actions.
- R4 Medium. Hall template offline: the banner flips every 3 s, the leave dialog is missing at times; when a colleague saved meanwhile all offline edits go while the notice says "your last change".
- R5 Low. Event select cut at 1440; a toast covers "Apply" on the proposal; the notice does not say that the edit was dropped; offline Back with nothing pending opens the browser's error page; an edit after the session ended goes to login without a word.

Not checked: real devices, screen reader, performance.
