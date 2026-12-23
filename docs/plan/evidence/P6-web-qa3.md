# Billing, privacy, landing: independent live check, round 3

Verdict: FAIL on one leak. N1 to N10 and F7 of round 2 are fixed. Withdrawn text is gone from the database, Redis, outbox, logs, activity log, feed, history and guest page. axe 0 violations.

- G1 High. After a guest withdraws consent, kitchen files made earlier (PDF, CSV) still download with the diet text, and the wedding's data export includes them. Delete sensitive export files on withdrawal, as `privacy/erase.ts` does for an erased guest.
- G2 Medium. 320 px (WCAG 1.4.10): public pages and every cabinet screen scroll sideways by 40 px because of `body { min-width: 360px }`. Without it no page overflows, except one cell of the Ukrainian price table by 7 px.
- G3 Low. After a partial refund the couple's payment says only "Paid"; the refunded sum is not shown.

Not produced: reminder and deletion mails in Polish and English.
