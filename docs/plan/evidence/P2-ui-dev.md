# P2 UI: hall editor and seating

Route `/app/w/[id]/seating`. Code: `apps/web/src/components/seating/`, `apps/web/src/lib/floor/`.

## Structure

- `lib/floor/engine.ts`: optimistic state (zustand vanilla), undo/redo from immer patches (50 steps),
  one queue per element, If-Match, polling with a cursor that only the poll moves, offline retry.
- `lib/floor/adapter.ts`: the only thing the editor knows about the server. A studio hall template
  implements the element operations and omits `seating` and `versions`; the guest UI then disappears.
- `components/seating/canvas/`: react-konva with a static and a drag layer (one shape each),
  element bitmaps cached in `lib/floor/sprites.ts`, gestures outside React.
- `canvas/plan-preview.tsx`: the plan as server-rendered SVG, visible until the canvas has painted.
- Keyboard and screen reader path: "tables as a list" seats and unseats without the canvas.

## Contract

Coded against `P2-api-dev.md`: client element ids, `previousRevision` (the cursor is never moved by
a mutation reply), rule `revision` with If-Match, seat counts after a resize computed with
`resizedSeatCount` so that undo records them. `at-table` is not used: seating a household goes
through `seating/batch`, which carries `expect` per guest. No API gaps block the editor.

## Changes outside the owned paths

- `packages/core/src/floor/labels.ts`: names in rows inside rectangular and banquet tables, so a
  table number never overlaps them (test in `packages/core/test/floor.test.ts`).
- `e2e/seating/smoke.mjs`, `scripts/measure/floor-perf.mjs`, `apps/web/test/seating-engine.test.ts`.
- Engine state is put into the store before server rendering (zustand serves the initial state
  during SSR and hydration).

## Checks

- `pnpm lint`, `pnpm typecheck`, `pnpm test` (375 passed), `pnpm build`: pass.
- `BASE_URL=http://localhost:3030 node e2e/seating/smoke.mjs`: drag and undo/redo, tap seating,
  dragging a guest and a household, conflict between two browsers, phone sheet, keyboard only: pass.
- One-off browser run (not kept as a test): nudge, resize handle, rotate handle, duplicate, delete,
  lock, marquee, align, version save/preview/restore, autoseat apply and undo, event switch, pinch
  (emulated two-finger touch): pass.
- axe on plan 1440/768/360, guest sheet 768/360, rules, proposal, versions, table list: no violations.

## Performance

`WP_SLOT=3 BASE_URL=http://localhost:3030 node scripts/measure/floor-perf.mjs` against a production
build: 40 round tables, 400 seated guests, 1440x900, zoom with names drawn.

Headless Chromium on a shared 4-core VM with no GPU. The numbers are a proxy, not a device
measurement. Load from other work moves them a lot, so the script also records the load average and
the p95 of an empty two-canvas page under the same throttle (16.8 ms in the runs below).

| Measure (median) | CPU x1, 3 runs | CPU x4, 5 runs | Budget |
|---|---|---|---|
| Plan on screen (server SVG) | 434 ms | 871 ms | 1500 ms |
| Canvas painted and editable | 532 ms | 2173 ms (1873 to 2520) | 1500 ms |
| Drag frame p50 | 16.7 ms | 16.7 ms | |
| Drag frame p95 | 16.7 ms | 50 ms at load 3 to 4.5 | 20 ms |
| Pan frame p95 | 16.8 ms | 67 ms | none |

At CPU x4 the drag p95 was 16.8 ms (two of three runs; median 16.8) when the load average was
about 2.5, and 33 to 66 ms between load 3 and 7. So:

- met at CPU x1: opening and dragging;
- met at CPU x4: plan visible;
- **not reliably met at CPU x4**: drag p95 (only in quiet runs);
- **not met at CPU x4**: time until the canvas can be edited.

In the trace the slow frames are spent in the browser's canvas commit; drawing in JavaScript is
about 3 ms per frame unthrottled, and only the drag layer repaints. Software canvas and forced GPU
rasterisation made no consistent difference. Next steps if a real device also misses the budget:
move dragged tables as a CSS-transformed layer, pan by transforming the canvas, and draw names one
frame after the tables.

## Not verified

- Real phones and tablets, WebKit, real trackpad and pinch hardware.
- A real screen reader (only axe and keyboard).
- Read-only states for an archived wedding or a helper without write access were not looked at.
