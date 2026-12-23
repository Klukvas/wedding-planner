# P2: floor and seating, core and server

The editor UI is a later package. Everything it needs is listed here.

## Core (`@wp/core`, pure, browser and node)

Units are plan centimetres, `x/y` is the centre of an element, rotation is clockwise degrees, y grows downwards.
Imports: `@wp/core/floor`, `@wp/core/seating` (or single files, e.g. `@wp/core/floor/seats`), `@wp/core/contracts/{floor,seating}` (zod schemas and DTO types).

### Floor
| Function | Use |
|---|---|
| `TABLE_TYPES`, `ELEMENT_TYPES`, `isTableType`, `DEFAULT_SIZE`, `DEFAULT_PARAMS`, `CHAIR_SIZE_CM`, `CHAIR_OFFSET_CM` | element catalogue |
| `minSize(type, params)`, `maxSeats(shape)`, `defaultSeats(shape)` | limits of the size and seat controls (60 cm per person, at most 45 cm) |
| `elementShapeSchema` (contracts) | the same validation the server runs |
| `seatsOf(element)` / `localSeats(element)` | `{index,x,y,angle}` in plan or element coordinates; `angle` points from the table to the chair |
| `partsOf`, `toPlan`, `toLocal` | table rectangles and coordinate conversion |
| `boundsOf(element, {seats})`, `hitTest(element, point, padding)` | bounds after rotation; `{kind:'seat',index}` or `{kind:'body'}` |
| `collisionBetween(a,b)`, `findCollisions(list)`, `createSpatialGrid(items)` | `overlap` or `tight` hints |
| `outOfHall(element, hall)` | crossed walls, chairs included |
| `createSnapIndex(items, hall)`, `snapMove(index, box, {grid, threshold})` | build at drag start (boxes without chairs, without the dragged one), call every frame; returns `dx, dy, guides, distances` |
| `alignElements(list, mode)`, `distributeElements(list, direction)` | new positions; send them with the bulk route |
| `describeElement(element)`, `outlinePath`, `elementSvg(element)` | one drawing for Konva (`circle`, `path`, `chair`, upright `text`), PDF and finder |
| `layoutSeatLabels(element, namesBySeat, {fontSize, measure, maxWidth, reserveRadius, placement})` | name labels in plan coordinates: anchor, `rotation`, `align`, `hidden`; no two overlap, the table number stays free |
| `shortName`, `fitName` | "Ім'я П." and truncation |
| `invertElementChange(change)` | undo/redo command for create, update, delete, restore |

Seat index rule: round tables put index i at -90° + i·360°/n. Other tables derive a fixed sequence of sides from the geometry, so changing the seat count only adds or removes the tail and a seat never changes its side. Order: side seats at 60 cm, then end seats (`ends`), then the tighter places; so up to the comfortable count toggling `ends` only adds or removes the tail. On rect and banquet tables 2k and 2k+1 face each other whatever the size or module count. A change of size or shape can renumber seats: the server then reassigns indices so seated guests keep their side and order (`remapSeats`), and returns them in `assignments`. A `PATCH` without `seatCount` on a table with end seats may raise `seatCount` so end chairs do not turn into side chairs, and toggling `ends` adds or removes just the end chairs (`resizedSeatCount`); take `seatCount` from the response and send it back on undo.

### Seating
`evaluateRules(rules, guests, placements, ignoreIds)` (live violation highlighting), `expandRule`, `apartPairs`, `autoseat(input)`, `pickSeats(seats, occupied, count, near)`, `seatingCounters({elements, guests, assignments})` (free, unseated, declined seats, lost list), `toSeatChanges(ops)`, `invertSeatChanges(changes)` (undo of a batch).

Undo/redo: the history stack (50 steps, immer) stays in the editor; core gives only the inverses. Drop an entry whose request answers 409.

## API

Base: `/api/v1/weddings/:weddingId/events/:eventId`. Section `seating`; R = read, W = write (helpers with the section included). Mutations need `Origin` and `x-csrf-token`. `If-Match` is the revision, `"12"` or `12`.

Every mutation result carries `revision` and `previousRevision` (the plan revision just before this change). The client may move its poll cursor to `revision` only when `previousRevision` equals the cursor; otherwise it polls `changes` from the cursor it has. Exceptions without a result to read: `DELETE /floor/versions/:id` (no plan change). After a version restore never move the cursor: the result does not list what changed.

| Route | | Body | Result |
|---|---|---|---|
| `GET /floor` | R | | `FloorPayloadDto`; 404 while there is no plan |
| `PUT /floor` | W | `{widthCm?,heightCm?,gridCm?}` (send `{}` for defaults) | get or create, `FloorPayloadDto` |
| `PATCH /floor` | W | size or grid; `If-Match` = `plan.settingsRevision` | `{plan, outOfHall[]}` |
| `GET /floor/changes?since=N` | R | | `FloorChangesDto` |
| `POST /floor/elements` | W | `type,x,y` plus optional `id`, shape, label, text, zIndex. A retry with the same `id` returns the existing element (possibly `deleted`) | 201 `ElementResultDto` |
| `PATCH /floor/elements/:id` | W | any fields, `type` switches table shape; `If-Match` | `ElementResultDto` |
| `DELETE /floor/elements/:id` | W | `If-Match` | tombstone, guests go to the lost list |
| `POST /floor/elements/:id/restore` | W | `If-Match` = tombstone revision | same id back, guests reseated if free |
| `POST /floor/elements/:id/duplicate` | W | `{id?}` for the copy; same retry rule | 201, copy offset by 40 cm, same number |
| `POST /floor/elements/bulk` | W | `{moves:[{id,revision,x,y,rotation?}]}` | all or nothing |
| `GET /floor/versions` | R | | `{versions}` |
| `POST /floor/versions` | W | `{name?}` | `VersionDto` |
| `GET /floor/versions/:id` | R | | `VersionPreviewDto` |
| `POST /floor/versions/:id/restore` | W | | `{revision, previousRevision, backupVersionId, skippedGuestIds}` |
| `DELETE /floor/versions/:id` | W | any version | 204 |
| `POST /seating/batch` | W | `{expectedRevision?, ops:[{guestId, expect, to}]}`; seat = `{elementId, seatIndex}` or null | `{revision, previousRevision, assignments}` |
| `POST /seating/at-table` | W | `{elementId, guestId}` (first free chair) or `{elementId, householdId}` (together), plus `expected?: [{guestId, seat}]` (`seat` as believed now, or null). When sent it must cover every guest who would move; else 409 `stale_version` | `{revision, previousRevision, assignments}` |
| `POST /seating/release-declined` | W | | `{revision, previousRevision, released, assignments}` |
| `GET /seating/violations` | R | | `{revision, violations}` |
| `POST /seating/autoseat` | W | `{reseat?}` | proposal `{revision, ops, unseated, unmet}`; apply with `/seating/batch` and `expectedRevision` |
| `POST /seating/rules` | W | `{type, members:[{guestId}|{householdId}]}` (2 to 50) | 201 `{revision, previousRevision, rule}`; `rule.revision` |
| `PATCH /seating/rules/:ruleId` | W | same; `If-Match` = `rule.revision` | `{revision, previousRevision, rule}` |
| `DELETE /seating/rules/:ruleId` | W | `If-Match` = `rule.revision` | `{revision, previousRevision}` |

Version routes answer 404 when `FEATURE_PLAN_VERSIONS` is off.

Errors the editor handles:
- `stale_version` 409: `details.element` or `details.elements` (current element, possibly `deleted`), `details.plan` (resize), `details.assignments` and `details.revision` (batch, at-table), `details.rule` (rules, possibly `deleted`).
- `conflict` 409: a client `id` that is already used in another plan.
- `seat_taken` 409 (`details.assignments`), `not_enough_seats` 409 (`details.free`, `details.needed`), `guest_not_invited` 409.
- `plan_limit_reached` 403 (`details.name = 'tables'`), `feature_unavailable` 403, `read_only` 403.

Client notes:
- Poll `changes` every `LIMITS.seatingPollSeconds` with the last `revision`. Entries replace by id (guest id for assignments); an assignment with neither seat nor `displacedFrom` removes it; `deleted` removes elements and rules.
- `declinedSeated` is the current list, because answers do not move the plan revision. Guests are not in the feed: reload `GET /floor` when an unknown guest id appears or a declined mark changes.
- A batch op with `expect:null, to:null` on a guest of the lost list dismisses the entry.
- Seat changes do not touch element revisions.
- `locked` is enforced by the editor and by autoseat, not by element routes.

## For other packages
- Guest deletion (guests module): `seatedGuests()` to ask for confirmation, `releaseGuestSeats(tx, weddingId, ids)` inside the deleting transaction (`apps/api/src/modules/seating/release.ts`). Without it, and after an event invitation is removed, seats are freed by the next read or write of the plan.
- Print module: `VersionsService.snapshotForExport(weddingId, eventId, userId)`, exported by `FloorModule`; an unchanged plan reuses its last export snapshot.
- Hall templates: `createElementSchema` and `elementShapeSchema`.

## Decisions taken here
- Element type is `dance_floor` (database enum), not `danceFloor`.
- The free limit of 5 tables is counted over all plans of a wedding. After a downgrade the oldest 5 stay editable; the rest can be emptied or deleted only.
- Rules and autoseat need the plan feature; deleting a rule does not.
- A smaller size or a shape change without `seatCount` keeps as many seats as fit; an explicit too large count is rejected.
- Growing a table or restoring it brings back guests who lost a seat there, if the seat is free.
- A version restore moves guests seated after the version to the lost list; guests already on the list stay on it. At most 50 saved and 30 automatic versions per plan.
- After a downgrade, undo of a table deletion may bring the wedding back to the table count it had before that deletion; a version restore may reach the current count or the count at the time the version was taken. Creating tables still obeys the limit.
- `GET` routes release seats of removed guests only for callers who may write; otherwise they just leave them out.
- A column of unequal sides is drawn and hit-tested as an ellipse.
- `together` is kept whole when any table allows it, otherwise split and reported in `unmet`; `apart` is never broken; a small child is never proposed without an adult of the family (`child_without_adult`).
- U tables seat the outer side; `inner` adds the inner side. On inner corners of T and U a few name labels can be `hidden` (show on tap).
- A declined guest can still be seated by hand; autoseat and "family together" skip them.
- No migrations. `scripts/synthetic/hall.ts` already satisfies the shape contract and is unchanged.

## Measured (slot 3, this machine)
| What | Result | Target |
|---|---|---|
| `GET /floor`, 40 tables, 400 seated, median of 15 | 60-63 ms | < 150 ms |
| idle `changes` poll | 26 ms | |
| element `PATCH` | 36 ms | |
| autoseat 400 guests, 40 tables | 34 ms (under 50 ms also when capacity is short) | < 200 ms |

Snap plus collision tests for a dragged table among 40 are asserted under 8 ms per frame in `packages/core/test/floor.test.ts`.

## Checks
`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:api` with `WP_SLOT=3`; API and worker boot from `dist`.
