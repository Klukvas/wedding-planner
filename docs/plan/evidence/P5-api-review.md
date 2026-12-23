VERDICT: FAIL (1 critical, 5 medium, 4 low). Commit 80bd4c6, WP_SLOT=7.

## Findings

1. CRITICAL, `packages/core/src/finder/match.ts:72` (`nameScore`). The public search backtracks over every combination of name words on the API thread. Names may hold 80 words. A free account seated 20 such guests; searching `a a a xyz` took 18.7 s. With 10, another request waited 8.0 s (normally 0.02 s). Anyone with the slug can stall the API. Remedy: cap words per name, compute word scores once, add a test.

2. MEDIUM, `apps/api/src/modules/print/print.service.ts:66` (`maySee`). A helper with only `print` gets 403 on the timeline and on creating its export, but can list and download (200) the timeline PDF the couple made. Remedy: require `timeline` read in list, get, download and delete.

3. MEDIUM, `apps/api/src/print/documents/kitchen.ts:113`, `:67`. Text that cannot wrap makes Chromium shrink the whole PDF, plan included, still labelled 1:100. In `print_package` a 200 mm wall printed at 147.8 mm (80-letter unbroken event title) and 133.3 mm (120-letter dish). Ordinary text is exact. Remedy: `overflow-wrap:anywhere` on flow pages; render the plan separately.

4. MEDIUM, `apps/api/src/print/compose.ts:151`, `:133`, `packages/core/src/print/kitchen.ts:82`. Tables are keyed by label. Guests at an unlabelled table show as "no table", allergies included, and get no place cards. Two tables labelled "1" merge into one row. The export gives no warning, though D11 requires one for duplicates. Remedy: key by element id; warn before export.

5. MEDIUM, `apps/api/src/modules/print/export.worker.ts:231`. One failing storage delete aborts cleanup. After three runs a second expired allergy file was still stored, past the 24 h limit (download is refused). Remedy: catch per file.

6. MEDIUM, `packages/core/src/timeline/index.ts:104`. Reordering overlapping items fails: A 10:00 (60 min), B 10:10 (5 min), order [B, A] gives A 09:15, B 10:00. Remedy: never start before the previous item.

7. LOW, `budget.service.ts:335`. If storage fails, deleting a vendor answers 500 although the vendor is gone; the contract stays and nothing retries it.

8. LOW, `PATCH /settings`. Changing currency turned 50 000 UAH into 50 000 EUR. Block it once amounts exist.

9. LOW, `finder.controller.ts:58`. 400 misses an hour per slug block every guest of that wedding; two addresses are enough (from reading).

10. LOW. An extreme plan (500 tables × 40 seats, A4) ends in `internal_error`; the worker survives. Old exports are not marked stale after changes.

## Checked and sound

- The four existing integration files pass (56 tests): plan locks, lapsed studios, signed links, revocation.
- Share tokens: only hashes stored, masked in logs.
- HTML injection: hostile names, titles, dishes, notes and theme colours were escaped. Network blocked.
- Browser killed mid-render: retried, done in 8.1 s. 1500 guests: 6.7 s.
- Contracts: type by content, safe names, attachment, `nosniff`; 15 replace/delete races left no orphans.
- Cross-wedding: 26 requests on foreign exports, contracts, timeline items and shares gave no access.
- Money sums, DST, after-midnight items (reading, existing tests). Declined guests leave the kitchen count.
- Finder: at most 3 matches, no surnames.

Not checked: paper output, S3 storage, wedding deletion (no route yet).
