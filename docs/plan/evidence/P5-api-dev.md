# P5 server: print and export, find your table, budget, timeline

## API

All paths are under `/api/v1`; `W` is `/weddings/:weddingId`.

| Method and path | Access | Notes |
|---|---|---|
| GET `W/exports` | print read | Latest 50; `pdfIncluded` |
| POST `W/exports` | print read | 202. `kind, eventId?, locale?, paper, names, dietary, allergyNames`. Works on a read-only wedding |
| GET `W/exports/:exportId` | print read | `status`, `progress`, `downloadUrl` when ready |
| GET `W/exports/:exportId/download?expires&signature` | print read (+ dietary for marked files) | Link made for one user, 15 min; 410 when altered or old |
| DELETE `W/exports/:exportId` | print write | Removes the file too |
| GET `/public/finder/:slug` | public | `state`, `opensOn`, names, brand, template |
| POST `/public/finder/:slug/search` | public | `{q}`; at most 3 matches, halls with tables only |
| GET `W/budget` | budget read | Readable without the plan (`included: false`) |
| POST, PATCH, DELETE `W/budget/{categories,items,vendors,payments}[/:id]` | budget write | Full plan |
| PUT, DELETE `W/budget/vendors/:vendorId/contract` | budget write | Multipart `file`; pdf, jpg, png, docx; 10 MB |
| GET `W/budget/vendors/:vendorId/contract` | budget read | Attachment only |
| GET `W/timeline` | timeline read | Items, overlaps, zone |
| POST `W/timeline/items`; PATCH, DELETE `W/timeline/items/:itemId` | timeline write | PATCH takes `shiftFollowing` |
| POST `W/timeline/shift`, `W/timeline/reorder` | timeline write | |
| GET `W/timeline/shares` | timeline read | `url` only for writers |
| POST `W/timeline/shares`; DELETE `W/timeline/shares/:shareId` | timeline write | Revoking needs no plan |
| GET `/public/timeline-shares/:token` | public | Own DTO; 410 once revoked |

Export kinds: `floor_plan`, `seating_list`, `table_cards`, `place_cards`, `kitchen_summary`,
`print_package`, `timeline` (PDF) and `kitchen_csv`. Export `errorCode` `nothing_to_print` is new.

Limits: finder 300 searches and 40 misses per address per 10 min, 2000 and 400 per wedding per
hour; 3 exports waiting per wedding, 60 an hour per user; 50 categories, 500 items, 200 vendors,
1000 payments, 200 timeline items per event, 20 active links.

## Checks (WP_SLOT=2)

- `pnpm lint`, `pnpm typecheck`: pass. `pnpm test`: 491 passed. `pnpm test:api`: 335 passed
  (one budget case added afterwards, its file and `routes` re-run: 16 passed).
- 150 guests, `print_package`, request to finished file: 1.0–1.15 s (limit 30 s), 36 pages.
  Single documents render in 0.2–0.8 s.
- Scale: the hall outline measured in the PDF drawing operators is within 0.5 mm on A3 1:100,
  A4 1:100 and A4 1:200; a 90 × 60 m hall tiles.
- Every font in the package has an embedded font file; `pdffonts` shows them as subsets.
- Renderer: a page asking for a stylesheet, image, frame and fetch made no request.

## Samples

`design/print/*.png` (synthetic wedding, uk and pl long names), regenerate with
`pnpm build:packages && pnpm exec tsx design/print/render.ts <out> [template] [uk|pl|en]`.
Looked at and reworked: colliding names on the plan, overlapping card columns, unreadably small
long names, a frame crossing the QR caption, faint hairline text on cards.

## Decisions and deviations

- `ExportJob` has no progress column, so progress (coarse) and options live in `params`.
- `core/print/theme.ts` repeats the first colourway of each template until the site theme of P3a
  is on this branch; then it should read from there.
- `CHROMIUM_EXECUTABLE_PATH` is read from the environment; it is not yet in `config/env.ts` or
  `.env.example` (not owned here).
- The worker needs `apps/web/src/fonts` and `messages/` at run time (for the production image).
- No plan has both PDF export and a watermark, so the watermark only shows if that changes.
- Names that would collide on the plan are shortened or left to the "guests by table" page.
- Finder search is POST, so names stay out of addresses and logs.
- Web still needs the pages `/find/{slug}` and `/t/{token}`.
- Not tested: paper output on a real printer; the 60 s timeout itself (abort is tested).
