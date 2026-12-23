# P2 API independent review: approve-with-changes

1. HIGH floor/plan-store.ts:99: lock inversion with the table quota. When the limit is finite lock Wedding before FloorPlan (create, duplicate, restore, version restore); use infra/transaction.ts retry; race test.
2. MEDIUM floor.service.ts:385, versions.service.ts:114: after a downgrade undo-delete and version restore answer 403. Allow restores that do not exceed the count before the delete or the current count.
3. MEDIUM versions.service.ts:255: restore loses guests already on the lost list. Keep displacedFrom.
4. MEDIUM seating.service.ts:103: `at-table` moves seated people without an expectation. Accept `expected` seats per guest, 409 when stale.
5. MEDIUM seating.service.ts:233: rules have no revision. Expose `revision`, require If-Match on PATCH and DELETE.
6. MEDIUM cursor: a mutation's `revision` used as a poll cursor skips a partner's edit. Return `previousRevision` from every mutation; client may advance only when previousRevision equals its cursor.
7. MEDIUM core/floor/seats.ts:195: rect with ends: resizing moves seated guests between sides. End seats go to the tail of the index order; toggling ends only adds or removes the tail.
8. LOW contracts/floor.ts:32: use the shared textSchema.
9. LOW versions: add DELETE for saved versions.
10. LOW floor.service.ts:439: GET must not write when the wedding is read-only; prefer releasing in the guest routes.
11. LOW create and duplicate accept a client-generated id, retry returns the existing element.
12. LOW draw.ts:91: non-square column drawn as a circle but hit-tested as a rectangle: draw an ellipse or force square. Banquet with an even number of modules: table number must not sit on a joint.
13. Autoseat property test needs an explicit timeout.
