# P3a: templates, wedding site, invitation editor, design helper

Web paths are under `apps/web/src` unless stated.

## Server

| Route | What it does |
|---|---|
| `GET/PATCH /weddings/{id}/site` | Editor state; partial update guarded by `version` (`stale_version` on conflict) |
| `PUT /weddings/{id}/site/publication` | Publishes or hides the wedding site |
| `POST /weddings/{id}/site/media` | Photo upload into a named slot or the gallery |
| `GET /weddings/{id}/site/media/{file}/{name}` | Owner's copy of a picture |
| `GET /guest/{publicId}/media/{file}/{name}` | Guest's copy; needs the guest session |
| `GET /weddings/{id}/ai`, `GET .../ai/generations/{gid}` | Quota, spend and results |
| `POST /weddings/{id}/ai/design`, `POST .../ai/image` | Queued in `ai`; quota reserved first |

Guest and public DTOs carry an optional `site`. Pictures are re-encoded to AVIF and WebP at 480,
960 and 1600 px with metadata dropped and orientation applied. Gift links are limited to
`send.monobank.ua`, the album to https; the service never handles money.

The design helper allows 3 free and 30 paid generations, returns the reservation on failure,
caches by prompt hash and stops at USD 1.5 per wedding. User text is passed as data; the answer is
validated by schema, contrast is enforced, only listed font pairs pass, and no markup or CSS is
accepted. The local providers are deterministic and labelled as a stub in the editor.

## Web

- Eight templates: olive, evening, poster, lemon, letter, ticket, monogram, photo. The ticket is
  "framed": card stock on a dark surround, so text on the surround takes the paper colour
  (`isFramed` in `packages/core/src/site/theme.ts`).
- One `InvitationBody` serves the guest page, the live preview and "as the guest sees it".
- Site sections: story, dress code, transfer, FAQ, gallery with keyboard and swipe viewer, album,
  gift, watermark. A `brand` field is accepted and optional.
- Editor at `/app/w/{id}/invitation`: template, style, texts per language, photos, sections, gift,
  helper; autosave with merge of a partner's edits.
- Link preview per template: names and date only, never photographs.
- Renders: `design/templates/{template}-{phone|desktop}-{uk|uk-long|pl-long|with-photo}.png`,
  2.5 MB in total.

## Checked

In Chromium against a production build:

- Screens of all eight templates, short and very long uk and pl names, 1 and 5 events, with and
  without a photograph; no horizontal overflow.
- axe 4.14: no violations on the eight guest templates, seven editor tabs and the guest preview,
  at 390 and 1440 px.
- Keyboard: envelope, gallery viewer (arrows, Escape, focus returns), FAQ, editor tabs.
- Editor: autosave while typing, merge with a second writer, publish and unpublish, upload and a
  rejected file, rejected gift link, proposals (try, apply, discard), a drawn vignette, preview in
  another language.

## Lighthouse 13.9 (mobile, shared machine)

Simulated throttling, median of runs:

| Page | LCP, s | CLS max |
|---|---|---|
| Olive, first visit with envelope | 1.24 | 0.000 |
| Olive, opened before | 1.25 | 0.000 |
| Photo with hero, envelope (9 runs) | 1.52 (1.51 to 2.71) | 0.000 |
| Photo with hero, opened (9 runs) | 2.30 (1.30 to 2.65) | 0.000 |
| Lemon, long names | 1.25 | 0.001 |
| Poster, long names | 1.25 | 0.002 |
| Letter, long names | 1.10 | 0.011 |
| Ticket | 1.24 | 0.000 |
| Evening | 1.40 | 0.001 |
| Monogram | 1.24 | 0.036 |

The photo page is bimodal in simulation: the higher mode appears when the model counts the web
fonts into the largest paint. With applied throttling (three runs) it gives 1.62 s opened and
1.75 s with the envelope. To be measured again on an idle machine. JS is 172 KB, total up to
464 KB.

## Gaps

- `i18n/messages.ts` gained the `site` and `ai` namespaces.
- `shareText` is stored and used for the link description; the delivery module does not read it yet.
- No studio brand resolver here; `brand` stays empty until that package supplies it.
- The neutral page shows no photographs, because media is for guests only.
- Not verified: WebKit and real devices, previews as shown by real messengers, real providers.
