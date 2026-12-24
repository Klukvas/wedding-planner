# Billing and privacy screens: independent live check, round 1

Verdict: FAIL (system F4, F5, F7; interaction F1, F2, F6; visual F2, F3, F9). Accessibility and slop PASS.

Passed live: couple checkout paid, late, duplicate, refund, declined, abandoned, closed tab, back, double click, two partners, two tabs, lost confirmation; studio up and down over the limits, cancel, past due, lapsed, several subscriptions; roles; provider down; test checkout unreachable with the real driver; exports, guest erasure, wedding and account deletion at a simulated date; no reporting script without a DSN.

- F1 High. Held payment, couple and studio: says it "will be refunded" (nothing is automatic) and shows the price, not the sum charged. `components/billing/payments.tsx`.
- F2 High. Studio, held: four notices that contradict each other; one advice cannot be followed. One notice.
- F3 High. Seating, sixth table or autoseat on the free plan: the toast is one word per line. Action below the text.
- F4 Medium. uk and pl `seating.json` call the plan "Full".
- F5 Medium. Money is written in different ways in billing, landing and budget, in all three languages. One formatter.
- F6 Medium. Studio limits (new wedding, team, halls, brand) explain but give no link to billing or back.
- F7 Medium. Polish mixes Wy and Ty, "wesela" and "śluby".
- F8 Medium. Account page for organisers: studio weddings without a couple say "invite a partner"; a sole owner is not told that the studio goes too.
- F9 Medium. The consents list is cut in the middle of a row and scrolls inside the page.
- F10 Medium. Production compose and Dockerfile do not pass `SENTRY_DSN` to web.
- F11 Low. Error reports keep names that are not in double quotes.
- F12 Low. Cancel Pro, buy Start: the sidebar says Pro, the page Start.
- F13 Low. No text says whether tax is included (owner question).

Not tested: yearly billing, real Creem, disputes, consent withdrawal by a guest.
