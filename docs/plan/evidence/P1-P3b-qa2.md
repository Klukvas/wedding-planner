# Couple cabinet and guest RSVP (round 2), sending (round 1): independent live check

Verdict: FAIL, no critical or high findings. Slop and visual PASS. Of the 12 findings of round 1, 10 are fixed; the title of `/g/<unknown>` and the event names are open.

1. Medium. Live updates: overview, guests and changes stay open while a guest answers in another browser; nothing changes after 40 s. Overview does not refresh on focus either.
2. Medium. Household language: a language that the wedding has not enabled is accepted (form and import) and silently replaced.
3. Low. Send board: with a revoked link the bar and the chips count different bases.
4. Low. `/g/<unknown>` has no title: `notFound()` in `generateMetadata`, `app/g/[publicId]/layout.tsx`.
5. Low. "Нагадати · N" is stale after a bulk e-mail.
6. Low. Event names differ between guests ("Святкова вечеря"), seating, CSV and mail ("Вечеря") and print ("Банкет").
7. Low. Splitting a household keeps the old automatic name; history shows neither split nor merge.
8. Low. The plus-one age select sits apart from the plus-one names.
9. Low. Sidebar breaks a long surname inside the word at 1440; the "46 nowych" badge wraps at 360.

Not covered: real devices, WebKit, screen reader, real mail delivery.
