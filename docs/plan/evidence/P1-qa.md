# P1 live QA and design check, round 1: FAIL (commit fd5c76b)

SYSTEM FAIL (1), INTERACTION FAIL (1–4), ACCESSIBILITY PASS, SLOP PASS, VISUAL PASS.

1. CRITICAL components/guests/household-form.tsx:223-270 and API updateGuest (guests.service.ts:349): saving a household silently reverts answers the family gave meanwhile. Diff against the opening snapshot, send changed fields only, version guest PATCH (409).
2. HIGH components/rsvp/form-state.ts:69: an added plus-one is preset "Буде" for every event. Start unanswered.
3. MEDIUM lib/query/providers.tsx: offline mutation spins forever and is sent after cancel. networkMode 'always' with an offline error.
4. MEDIUM rsvp-form.tsx:99: two families' links in one browser: explain before reloading, keep input.
5. MEDIUM household-detail.tsx:228: show the remaining number of plus-ones.
6. LOW import-flow.tsx:414: double click sends two commits.
7. LOW long couple names truncate in the wizard mini card and sidebar; wrap or shrink.
8. LOW Back inside the wizard goes to the previous step; Back closes an open household sheet.
9. LOW deadline passes while the form is open: keep the typed answers visible as text.
10. LOW session expiry on save loses input: keep a draft in sessionStorage.
11. LOW /g/unknown has no title; favicon is missing.
12. LOW left invitation card should stick on desktop; event names equal in cabinet and guest page; plural forms in "з 51 родин".
