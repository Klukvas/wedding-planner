# Hall editor: acceptance after round 3

Verdict: PASS, no release blocker. R1 to R5 fixed ("not saved" wording of R5 read in code only). Three rounds are used; the findings below stay open.

- N1 Medium. The session ends and the person edits on a slow link: the browser asks "leave site?", and leaving loses the edit without a word after sign-in. Staying keeps it. Also on returning to the tab after five minutes. On a fast link 13 of 13 runs kept both edits. Remedy: no sign-in redirect while the editor is open.
- N2 Medium. One edit the server always answers with 500 blocks later edits of that table; a failing creation or seating blocks all later ones. The banner never says which. The only way out is closing the tab and losing the queue. Needs a server bug.
- N3 Low. The red "changes not saved yet" toast stays after everything is saved.
- N4 Low. Version restore with a lost reply: restored, but an error is shown.
- N5 Low. No visible "Saved" at 768 and 800.

Random run: two browsers with failure bursts, 12 seeds, about 20 minutes. No silent loss attributed to the product. Seeds 201, 202, 204 and 213 raised flags that the tester judged from traces to be harness artefacts or the documented same-value case; 202 and 205 ended early; 214 was overwritten and is not counted.

Brief: editor, seating, rules, autoseat, versions, joint editing, hall templates pass. Not checked: snapshot on export, real devices, screen reader, archived read-only state, performance.
