# P2 hall editor, independent live check, round 1

Verdict: FAIL (system, interaction, accessibility, visual); slop PASS.

Critical
1. Partner moves a table during my drag; my release overwrites it without a notice (`canvas/gestures.ts` snapshots).
2. The same element edited while I am offline: my edit vanishes without a notice (`engine.ts` `pull()` advances the revision, so `refused()` finds nothing).

High
3. Move a table twice on a slow link, switch event: the second move is lost (`connect()`/`enqueue` skip queued jobs once disposed).
4. `seat-chooser.tsx`: a long family line pushes seat buttons and search off the panel.
5. At the default fit (53 %) and on tablets chairs are not hit-testable; drops on chairs fail silently.
6. Names are 4.8 px at 53 %. Show from about 9 px, otherwise number and count in screen pixels; one placement rule.

Medium
7. Phone: the guest sheet reopens after every placement.
8. Versions list is stale after a restore.
9. Hall resize cannot be undone.
10. Duplicate copies the table number; copy, delete, paste gives nothing.
11. Overlap and out-of-hall are marked by colour only.
12. List view: focus is lost after the seat dialog; the family line lacks a name.

Low: banquet number off-centre; pale strokes at fit; `SpriteCache.prune` unused; `releaseDeclined` 409 shows the rules notice; phone event select 28 px.

Performance, loaded machine (load 6 to 11): CPU x4 visible 974 ms, editable 2809 ms, drag p95 66.7 ms, pan 83 ms, empty canvas 33.4 ms; CPU x1 editable 729 ms, drag p95 16.7 ms.
