# Public pages: independent check, round 1

Verdict: FAIL (visual). System, interaction, accessibility and slop PASS.

High
1. Prices are shown but nothing can be bought until the billing screens exist (release gate).
2. uk `/pricing`, `pricing.activeNote`: "Пізніші весілля доступні для перегляду" says the opposite. Should be "Давніші весілля доступні лише для перегляду".
3. FAQ questions have no question marks in any language (`faq.items.*.q`).

Medium
4. Product shots are upscaled at 1440, DPR 2 (studio 1440 px for a 1214 px slot, hall 1920). Capture at 2430 px.
5. The guests shot is the full cabinet shrunk to 420 px, unreadable; the studio shot has two rows and empty panels.
6. Prices come from the config seed although `GET /billing/prices` exists.

Low
7. uk hall lead: "Стільці стають самі" should be "Стільці розставляються самі".
8. uk studio phone shot shows a Polish demo couple.
9. "Без обмежень" for guests against the technical cap of 1500 in `config/limits.ts`.
10. OG images leave a lone last word; old "Налаштуван…" in phone shots; the 360 hall shot cuts tables.
11. The footer address is `support@localhost` unless `SUPPORT_EMAIL` is set.

Lighthouse mobile, medians of 3, load 5.1 to 5.7: `/uk` performance 95, LCP 2.40 s, CLS 0, TBT 83 ms; `/pl/pricing` 94, LCP 2.77 s, CLS 0, TBT 76 ms. These replace the 1.37 s in the author's notes.
