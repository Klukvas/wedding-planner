# P2 UI: hall editor and seating

Route `/app/w/[id]/seating`. Code: `apps/web/src/components/seating/`, `apps/web/src/lib/floor/`.

## Structure

- `lib/floor/engine.ts`: optimistic state (zustand vanilla), undo/redo from immer patches (50 steps),
  one queue per element, If-Match, polling with a cursor that only the poll moves, offline retry.
  Queued changes are sent even after the editor is left.
- `lib/floor/adapter.ts`: the only thing the editor knows about the server. A studio hall template
  implements the element operations and omits `seating` and `versions`; the guest UI then disappears.
- `components/seating/canvas/`: react-konva with a plan layer and a marks layer (one shape each),
  element bitmaps cached in `lib/floor/sprites.ts`, gestures outside React. What is dragged is
  drawn once into a small canvas and moved by CSS (`lifted.ts`); a pan or zoom moves the layers,
  which reach beyond the screen, and repaints only when they no longer cover the hall.
- `canvas/plan-preview.tsx`: the plan as server-rendered SVG, visible until the canvas has painted.
- Keyboard and screen reader path: "tables as a list" seats and unseats without the canvas.

## Contract

Coded against `P2-api-dev.md`: client element ids, `previousRevision` (the cursor is never moved by
a mutation reply), rule `revision` with If-Match, seat counts after a resize computed with
`resizedSeatCount` so that undo records them. `at-table` is not used: seating a household goes
through `seating/batch`, which carries `expect` per guest. No API gaps block the editor.

## Co-editing rules

- A change of another property of the same element is kept beside theirs. Where both changed the
  same one (x and y count as one), or one removed the element, theirs stands and a toast names it.
  The same holds for the hall size and grid, and for a drag or a handle the partner overtook.
- Seats: a refused batch says so, unless the server already holds what was asked.
- Leaving or switching events waits for the queue; without a connection it asks first.

## Choices worth knowing

- Names are drawn at 9 px or more on screen, or not at all. The largest name is 16 cm, so they
  appear from about 94 % zoom. Without names the number and seated count are sized in screen
  pixels, side by side on a shallow table.
- A duplicated table keeps its number (BRIEF: the label is kept on copy); the context bar warns.

## Changes outside the owned paths

- `lib/floor/` is not in the fix round's list of paths; the lost-edit findings live there.
- `packages/core/src/floor/labels.ts`: names in rows inside rectangular and banquet tables, so a
  table number never overlaps them (test in `packages/core/test/floor.test.ts`).
- `e2e/seating/smoke.mjs`, `scripts/measure/floor-perf.mjs` (`FIXTURE`, `GUESTS`),
  `apps/web/test/seating-engine.test.ts`, `apps/web/test/seating-conflicts.test.ts`.
- Engine state is put into the store before server rendering (zustand serves the initial state
  during SSR and hydration).

## Checks

- `pnpm lint`, `pnpm typecheck`, `pnpm test` (520 passed), `pnpm build`: pass.
- `BASE_URL=http://localhost:3030 node e2e/seating/smoke.mjs`: drag and undo/redo, tap seating,
  dragging a guest and a household, conflict between two browsers and after being offline, a
  refused drop, phone sheet, keyboard only: pass.
- One-off browser run (not kept as a test): nudge, resize handle, rotate handle, duplicate, delete,
  lock, marquee, align, version save/preview/restore, autoseat apply and undo, event switch, pinch
  (emulated two-finger touch): pass in the first round, not all repeated after the fixes.
- axe on the editor and the table list at 1440/768/360 and on the hall editor with its shortcuts
  dialog: no violations.

## Performance

`WP_SLOT=3 BASE_URL=http://localhost:3030 node scripts/measure/floor-perf.mjs` against a production
build: 40 round tables, seated guests with names, 1440x900. Headless Chromium on a shared 4-core VM
with no GPU, so the numbers are a proxy, not a device measurement.

Old build and fixed build in turn on the same data, CPU x4, medians of 5 runs; the empty two-canvas
page stayed at p95 16.7 to 16.8 ms.

| Measure | 200 guests, load 5 to 7.5 | 400 guests, load 7 to 9 | Budget |
|---|---|---|---|
| Drag frame p95 | 33.3 to 33.3 ms | 33.4 to 33.4 ms | 20 ms |
| Pan frame p95 | 66.6 to 33.3 ms | 66.7 to 33.4 ms | none |
| Canvas editable | 1999 to 2095 ms | not comparable | 1500 ms |

Opening, 7 runs with the order rotated, load about 8.5: 2553 to 2031 ms (200) and 2825 to 2363 ms
(400). The fixed-order run above shows no difference, so treat the gain as unproven.

- **Not met at CPU x4**: drag p95 and time until the canvas can be edited.
- Panning is better. **Dragging is not measurably better**, although the table now moves as a CSS
  layer: main-thread time goes into the compositor commit of plan-sized canvases either way. The
  empty marks layer is taken off the screen, which was needed just to stay level.
- Drawing names later was tried for opening and made no difference.

## Not verified

- Real phones and tablets, WebKit, real trackpad and pinch hardware, any device with a GPU.
- A real screen reader (only axe and keyboard).
- Read-only states for an archived wedding or a helper without write access were not looked at.
