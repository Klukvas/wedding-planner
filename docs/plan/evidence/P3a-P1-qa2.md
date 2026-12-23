# Templates, site editor, assistant (A) and couple cabinet (B): independent check, round 2

Verdict: A FAIL, B PASS. axe 0 violations. Old findings of A are fixed except lone words in body copy and the centred answer block in left-aligned templates. All old findings of B are fixed (the message texts and the merge history by code only).

New in A
- N1 High. `apps/web/src/components/site/editor/draft-engine.ts` `save()`. The partner saves texts while I type; during the conflict retry (150 to 600 ms) I type in another field: the partner's texts are wiped in all languages, the status says saved. If the partner removed a photo and I reorder, an endless 404 and nothing saves again. 4 of 5 random two-tab runs lost edits.
- N2 Medium. Closing the tab offline or within 700 ms of typing loses text without a warning.
- N3 Medium. A dark studio logo is invisible in the footer of "evening".
- N4 Medium. The vendors' timeline `/t/<token>` shows no studio brand.
- N5 Low. `/find` and `/t` titles name the service on the studio_brand plan; the finder shows logo and name twice.
- N6 Low. Retired photos escape the quota.
- N7 Low. The "merged" notice never goes away.

Design, cheapest looking first
1. Poster with a photo at 768 and 1440: faces cropped; on phones the date falls below the fold. A focal point is needed.
2. Photo template without a photo looks like a missing image.
3. Ticket at 1440: a small card in an empty field.
4. Below the card all templates share one skeleton.
5. A gallery of five leaves a hole in the last row.
6. Centred answer block in left-aligned templates.
7. Evening with long Polish names: the date is cut by the fold.
8. Lemon at 1440x900: the arch is cut by the fold.
9. Polish monogram "A" is cropped at the left.

Not covered: WebKit, real devices, screen reader, performance.
