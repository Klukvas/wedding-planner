# Billing, privacy, landing: independent live check, round 2

Verdict: FAIL. System and slop PASS; interaction (N2, N4), accessibility (N5, N6), visual (N1, N2) FAIL.

Passed live: a new couple hits every limit, pays from the seating screen with a late confirmation and returns with 5 tables and 2 seated guests intact; yearly purchase; disputes; 14 error reports and the logs carry no guest name, e-mail, diet or invitation token.

Round 1: F1, F3, F5, F6, F8, F9, F11, F12 fixed; F10 by reading the configuration; F2 except N7; F7 except "Wasz plan" in Polish studio billing; F4 fixed on another branch; F13 is an owner question. Landing 1, 2, 3, 6, 7, 9, 10 fixed.

- N1 High. `/pl/pricing` at 360, studio table: "25 USD55 USD95 USD" collide, the last is cut.
- N2 Medium. Seating at 1440: "Посадити разом" on a long-named family makes the sidebar 302 px wide in 264 px. `min-w-0` on the banner.
- N3 Medium. A guest withdraws consent: the couple's feed says only that food details changed. Say it was withdrawn and lists need reprinting.
- N4 Medium. After the withdrawal and a reload: "we restored what you have not sent", though nothing is unsent.
- N5 Medium. Withdrawal by keyboard drops focus to `body`.
- N6 Low. API down, guest RSVP: the error page has no title.
- N7 Low. Studio with a held payment: other pages say "subscription needed", billing marks Pro as current. Use "being checked".
- N8 Low. Account of a studio owner with ten weddings without a couple: ten identical paragraphs.
- N9 Low. Changing the billing interval opens "Move to Pro?".
- N10 Low. After a dispute the overview says nothing.

Not tested: real Creem, partial refund, Polish and English e-mails.
