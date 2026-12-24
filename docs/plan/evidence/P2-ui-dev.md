# P2 UI: hall editor and seating

Route `/app/w/[id]/seating`. Code: `apps/web/src/components/seating/`, `apps/web/src/lib/floor/`.

## Structure

- `lib/floor/engine.ts`: confirmed server state plus unsent writes (zustand vanilla), undo/redo per
  intention (`doc.ts`, `history.ts`), one queue per element, If-Match, polling with a cursor that
  only the poll moves, retry (`failure.ts`). Queued changes are sent even after the editor is left.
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

Every own edit is an intention: writes of one property, seat or hall value each, with the value it
was based on. It is applied, merged or refused with a notice, and undo covers exactly it.

- A change of another property of the same element is kept beside theirs. Where both changed the
  same one (x and y count as one), or one removed the element, theirs stands and a notice names it.
  The same holds for the hall size and grid, and for a drag, a typed value or a carried guest the
  partner overtook. A typed value is compared with what was there when typing started.
- A click or key press on a plan that already shows the partner's change is a new edit.
- Undo writes back only values that are still what the intention left. It always answers for the
  latest step: if the partner changed all of it, it says so and stops there; if only some of its
  properties, the rest goes back and it says that. The next press takes the step before. Redo is
  the same. A yes-or-no that the partner already set back is silently done.
- Seats: a refused batch says so, unless the server already holds what was asked.
- Leaving or switching events waits for the queue. While the server is out of reach, the person
  stays on the page or asks to leave once everything is saved; a new edit cancels that. Offline
  with nothing pending, Back stays and says why. Closing the tab warns.

## Failed requests

`lib/floor/failure.ts` decides for sending and polling alike; a banner names the state until a
request succeeds. A write is safe to repeat: before judging a refusal the engine reads the plan
again and counts what is already there as done.

| Failure | The edit | Banner |
|---|---|---|
| No network | kept, retried | no connection |
| No answer in 20 s, 5xx, 408, unreadable success, 401/403/404 not from the API | kept, retried (back-off up to 8 s, no limit) | server not answering |
| 429 | kept; writes and polls pause for `retryAfter` | too many requests |
| 401, CSRF | kept, retried; the page stays | signed out, link opens sign-in in a new tab |
| 403, 404 from the API | dropped with a notice, plan read-only until a read succeeds | no access |
| `read_only` | dropped with a notice, plan read-only | the view-only line |
| 409, 412 | built on the newer revision; refused with a notice if the partner changed the same property | none |
| Other 4xx (400, 422, plan limit) | refused with a notice, not repeated | none |

Rules and releasing declined seats are not queued: a failure is reported and nothing is repeated.
Autoseat and version restore start only once everything is saved.

The hall template follows the same table. It saves the whole hall, so when a colleague saved in
between, the newer hall replaces the local one and the notice counts the edits that were dropped.
A save whose reply was lost is recognised by the hall's content and not reported as theirs.

## Edits against trouble

`apps/web/test/seating-intentions.test.ts` runs each edit below against each column.

| Column | Test |
|---|---|
| Applied; undone exactly | is applied and undone exactly |
| Partner before, already on screen | gives way to a change made before it and already on the screen |
| Partner before, not yet polled | gives way to a change made before it and not yet polled |
| Partner during; offline | gives way to a change made while offline |
| Partner during; request in flight | gives way to a change made on a slow link |
| Partner after ours arrived, reply lost | gives way to a change made with the reply lost |
| Offline, page left or event switched | is delivered after an offline spell, and after the editor was left |
| Refused by the server | is taken back with a notice when the server refuses it |
| Undo after a partner's change | is not undone over a later change, polled / not polled |

Edits with all columns (test group of the same name): drag, resize handle, rotate handle, rotate
button, typed size, typed table number (a caption takes the same path), typed hall width, grid
select, shape select, seats stepper, ends checkbox, keyboard nudge, align, lock, delete, seat, swap,
unseat. Not run: delete x undo after a partner's change (nothing is left for them to change).

| Other edit or trouble | Test group in the same file |
|---|---|
| Add, paste, duplicate: offline, reply lost, undo over a partner | adding, pasting and duplicating |
| Delete refused: no undo left, earlier move untouched (F) | a delete |
| Seat count of a reshaped table (E) | the seats of a reshaped table |
| Autoseat: applied, undone, refused | an autoseat proposal |
| Version restore against an unsent partner change | a restored version |
| Release of declined guests: undo, offline | releasing the seats of guests who declined |
| Rule edited or removed by the partner | a seating rule |
| Tab close | closing the tab |

- `seating-random.test.ts`: two editors, 120 seeds of 120 steps, run twice: with cut and slow
  links, and with 5xx bursts, 429, timeouts, lost replies and ended sessions added. No overwrite of
  an unseen value, no undo of a partner's change, no edit lost without a notice, no error, both
  converge. One case is allowed: where both asked for the very same value and only the partner's
  arrived, it cannot be told from a lost reply and counts as the author's own. Copied tables get
  random ids, so a seed is not exactly repeatable.
- `seating-failures.test.ts`: each row of the failure table, lost replies, the 429 pause, undo over
  a partner.
- `seating-pick.test.ts`: chairs before handles, handle targets clear of the chairs.
- `seating-order.test.ts`: list order follows the interface language.

Found by the matrix and the random run, fixed: undoing an added table unseated the partner's guests;
a half-typed value was dropped when its field went away; saving a removed rule recreated it; a
carried guest moved although the partner had just seated them; quick start wrote over a hall size
changed meanwhile; a shape change kept a seat count the table could not hold; a resize jumped to the
handle; a seat change could be sent out of order with a table change; a partner's change that
matched an unsent one was taken for our own; the undo of a refused edit was still sent.

## Fix round 2

- Guest rows: WebKit reports a tap's click as a mouse, so the pointerdown type decides (B).
- `pick.ts`: chairs win over handles; handles stand outside the chairs, 44 px on touch (C).
- Focus stays on the plan or a button after restore, autoseat, delete and logo save (G, I).
- A wedding that is no longer open to the person says so instead of "page not found".
- Lists sort by the interface language, not the server's or browser's locale.

## Fix round 3

- R1: the failure table above. Outages of the API (stopped, 500, 502, 503) keep every edit.
- R2: undo never passes over the latest step to an older one.
- R3: from 768 up, duplicate, rotate, lock, delete and deselect are pinned at the end of the context
  bar; the properties scroll beside them, with a button that says there is more. 44 px on touch.
- R4: the hall template keeps a steady banner and leave dialog, and counts dropped edits.
- R5: the event select takes the room it needs; toasts move to the top while a proposal or a saved
  version has its bar at the bottom; a refused edit says it was not saved.

## Choices worth knowing

- Names are drawn at 9 px or more on screen, or not at all. The largest name is 16 cm, so they
  appear from about 94 % zoom. Without names the number and seated count are sized in screen
  pixels, side by side on a shallow table.
- A duplicated table keeps its number (BRIEF: the label is kept on copy); the context bar warns.

## Changes outside the owned paths

- Round 3: `apps/web/src/components/ui/toast.tsx` gains `useToastsAtTop` (position only).
- Round 2: `apps/web/src/app/app/w/not-found.tsx` (the removed member's screen; the wedding layout
  answers "not found", so only a boundary there can say why).
- Round 1: `lib/floor/` was not in its list of paths; the lost-edit findings live there.
- `packages/core/src/floor/labels.ts`: names in rows inside rectangular and banquet tables, so a
  table number never overlaps them (test in `packages/core/test/floor.test.ts`).
- `e2e/seating/smoke.mjs`, `scripts/measure/floor-perf.mjs` (`FIXTURE`, `GUESTS`),
  `apps/web/test/seating-engine.test.ts`, `apps/web/test/seating-conflicts.test.ts`.
- Engine state is put into the store before server rendering (zustand serves the initial state
  during SSR and hydration).

## Checks

- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm e2e` (phone steps in WebKit):
  pass (round 3).
- `BASE_URL=http://localhost:3060 node e2e/seating/smoke.mjs`: drag and undo/redo, tap seating,
  dragging a guest and a household, conflict between two browsers and after being offline, a
  refused drop, the top chair of a selected table, leaving offline, an unanswering server, the
  table actions on a 768 touch screen, phone sheet, keyboard only: pass.
- In the browser, round 3: the API stopped and started again; 500/502/503, 429, lost and missing
  replies, 400, an ended session, access taken away; hall template offline and against a
  colleague; two browsers and browser plus API partner at random with faults.
- Context bar in uk, en and pl at 768 to 1440, every table shape: all actions on screen.
- WebKit (Playwright image), emulated iPad portrait and landscape and iPhone 13: table actions,
  outage and recovery.
- axe on the editor (also with the banners), table list, guest sheet, studio halls and hall
  template at 360, 768, 1024 and 1440: clean.

## Performance

Round 3, before and after, `FIXTURE` shared, builds alternated, CPU x4, 12 runs each, load about 2.3,
medians: drag frame p95 16.8 and 16.8 ms, pan p95 16.8 and 16.8 ms, canvas editable 1526 and
1567 ms. Under load 3 to 10 the same script swings between 16.8 and 50 ms for either build. Over 24
drags each, counted through CDP: 114 layouts and 120 style recalculations in both, script time 62.5
and 61 ms.

The numbers below are from earlier rounds, on a busier machine.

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

- Limits: `retryAfter` is read from the error body, not the header. Queries outside the plan can
  still send the page to sign-in when the session ends (the browser then warns about unsaved
  edits). A server that answers 500 to one request every time keeps the banner and that edit.
- Real phones and tablets, real trackpad and pinch hardware, any device with a GPU.
- A real screen reader (only axe and keyboard).
- Read-only states for an archived wedding or a helper without write access were not looked at.
