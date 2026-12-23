# P4 studio cabinet: independent live check, round 1

Verdict: FAIL (interaction, accessibility, visual). System and slop PASS.

Critical
1. Hall template editor: add a table, toolbar back, browser back, add another: the editor opens on the old hall and one table is lost. Fetch fresh on mount, add a revision.
2. Two tabs on one hall template: last write wins. `If-Match` revision, 409, reload.

High
3. Guest pages ignore the studio brand (logo, colour, name) although the view carries `brand`.
4. Stale dashboard after creating a wedding (30 s `staleTime` with `initialData`). Invalidate `['studio', id, 'weddings']`.
5. Focus falls to `body` after closing dialogs without a trigger (`ui/dialog.tsx`), after saving helper sections and after unlinking.
6. No way to subscribe from the studio cabinet (belongs to the billing screens).

Medium
7. Search and page are lost on browser back.
8. 360 px: an unbroken long name widens the cards to 403 px.
9. The only bulk action is CSV; no manual archive.
10. Sign-in on a studio subdomain shows the product wordmark and tagline.
11. Editor toolbar at 1440: a long hall name clips the save state.

Low
12. Multi-line rows without vertical padding; "Налаштування" clipped in the tab bar at 360; identity link 40 px.
13. A blocked "new wedding" shows an editable form; the past-date error is not linked to its field; a removed member sees "page not found".
14. `BRAND_DOMAIN=localhost`: sign-in on a subdomain answers 403 (development only).
15. No subdomain availability check; one request per hall thumbnail; the reason of a view-only studio is vague.

Not verified: WebKit, screen reader, switching between two studios.
