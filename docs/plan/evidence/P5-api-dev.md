# P5 server: print and export, find your table, budget, timeline

## API

All paths are under `/api/v1`; `W` is `/weddings/:weddingId`.

| Method and path | Access | Notes |
|---|---|---|
| GET `W/exports` | print read | Latest 50; `pdfIncluded`, `finderSlug` (null while off) |
| POST `W/exports` | print read | 202. `kind, eventId?, locale?, paper, names, dietary, allergyNames`. Works on a read-only wedding |
| GET `W/exports/:exportId` | print read | `status`, `progress`, `downloadUrl` when ready |
| GET `W/exports/:exportId/download?expires&signature` | print read (+ dietary for marked files) | Link made for one user, 15 min; 410 when altered or old |
| DELETE `W/exports/:exportId` | print write | Removes the file too |
| GET `W/finder` | settings read | `enabled`, `slug`, days, `tableWarnings` per event (D11) |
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
`print_package`, `timeline` (PDF) and `kitchen_csv`. Export `errorCode` `nothing_to_print` and
`plan_too_large` are new, as is `currency_locked` on `PATCH W/settings`. A timeline export needs
timeline read to be listed, fetched, downloaded or deleted. `outdated` on an export means the
wedding data behind it changed after it was requested (read from the activity log).

Limits: finder, per address and wedding, 300 searches and 40 misses per 10 min, then 429; per
address over all weddings 900 searches per 10 min. Per wedding, past 600 misses or 6000 searches
in an hour nobody is refused, but only whole names are found (no beginnings, no typos).
Matching reads the first 4 words of a first name and of a surname, 24 letters each, and stops
typo comparison after 4 million table cells per search. A plan with more than 500 000 chairs and
elements times sheets is not drawn. 3 exports waiting per wedding, 60 an hour per user; 50 categories, 500 items, 200 vendors,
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

## Review round 1

Findings 1, 2, 5 to 10 of `P5-api-review.md` are fixed, each with a test that failed before.
Measured: the worst hostile list of 1500 guests takes under 0.3 s per search; 1500 plausible
guests use 0.3 million of the 4 million cells.

- Finding 10: any later change in the wedding's guests, plan, events, menu or settings marks a
  hall document outdated, also a change that this particular sheet does not show.
- Finding 7: a contract the storage refuses to delete is marked expired and removed by the
  export cleanup job.
- Added for the web screens: `timezone` for the timeline document, `finderSlug` in the export
  list, and `GET W/finder`. `core/finder/tables.ts` has the same result shape as
  `core/print/tables.ts` on the web branch; after the merge one can reuse the other.
- Guest search and import duplicate detection were read for the same pattern as finding 1: both
  are linear, and import grouping is bounded by 2000 rows.
- Checks (WP_SLOT=7, databases recreated first): `pnpm lint`, `pnpm typecheck` pass; `pnpm test`
  514 passed; `pnpm test:api` 363 passed.
