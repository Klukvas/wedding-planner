# P3a templates, site, design helper: independent check, round 1

Verdict: FAIL (interaction, accessibility, visual). System and slop PASS. Paths are under `apps/web/src` unless noted.

High
1. Two tabs lose photos: B uploads, A reorders the gallery, B's photo disappears and the file is deleted. `rebase` in `components/site/editor/merge.ts` merges only `content`. Merge the gallery by id, other fields by key.
2. Autosave jams: B deletes a photo, A reorders, every retry resends the refused patch and later edits are never saved. Drop missing ids on rebase.
3. A failed generation is silent: `AiService.state()` returns only reserved and done rows.
4. Ticket at 1440: the language switch is cream on cream.
5. Ticket at 1440 with one event: "Церемонія" breaks inside the word; dates split from months (768, 1440, pl phone).
6. The gallery collapses until photos load, CLS 0.377 on a phone. `width: 100%` on `.grid` in `gallery.module.css`.
7. `apps/api/src/providers/llm/http.ts` sends JSON schema with `minimum`/`maximum`, which structured outputs may refuse.

Medium
8. Photo template with a hero: LCP medians 2.32 s and 1.89 s on a loaded machine. No image preload, 10 fonts (149 KB) compete.
9. Gift form: field errors beside "saved"; changing tabs discards the values.
10. Applying a proposal overwrites the couple's own texts without undo.
11. Letter, single guest: "Дорогі наші Василь", "Kochani Василь" are ungrammatical.
12. Clipped labels: editor tabs at 390 and 1440, bottom navigation "Налаштування" at 390.
13. Olive sprig off centre; a lemon leaf crosses the arch line.
14. A lone last word ("весілля", "ślub") on five templates.

Low: no autosave retry on reconnect; map link 34 px; answer-received text centred over left-aligned text; focus box on mouse click; the guest API returns gift data and texts of switched-off sections; album URL accepts credentials and localhost.

Gaps found elsewhere, same area
- Delivery e-mails and messages ignore the couple's `shareText` stored in the site content.
- Guest pages show the product brand from config, not the studio `brand` of the payload (watermark included).
- The sticky invitation card in the couple's cabinet, the missing title of `/g/<unknown>`.

Not tested: real providers, WebKit, OG image appearance.
