# P6: public pages (dev)

Scope: home, studios, pricing, 404/500, metadata. The account page was removed from this
package: it ships from another branch.

## What is where

- Routes: `apps/web/src/app/[locale]/{page,pricing/page,studios/page,opengraph-image}.tsx`,
  `app/{sitemap,robots,icon.svg,not-found,error}`.
- Components: `apps/web/src/components/landing/`. Copy: `messages/*/landing.json`.
- Prices, limits and locales come from `config/`; rows of switched-off features are hidden.

## Product imagery

- Hero: the Olive template rendered live, with a capture of the guest reply form.
- Cabinet screens: captures of the production build on demo data (`pnpm seed:demo`, names
  localised for pl and en), labelled as demo data on the page.
- Template shelf: captures of the eight templates, 362x775 at device scale 2, resized to 520 px
  wide. The height fits the tallest card in the longest language. Live cards were replaced by
  captures: with them the home page was 454 KB of HTML and had a median score of 79.
- Files: `components/landing/shots/{uk,pl,en}/`, AVIF (quality 55) and WebP (quality 80).
- Capture again after a visible change to a template or to a captured screen. No capture script
  is committed. For the template cards, render `<template.Card>` inside `TemplateScope` for each
  key with the data of `sampleCard(locale)` on a temporary page under `app/dev/`
  (`UI_GALLERY=on`), screenshot each, then delete the page.

## Checks

- `/uk`, `/pl`, `/en`, their pricing and studios pages and a 404 at 360, 768 and 1440: no
  horizontal scroll, no axe violations, no cookies, no broken images. The only controls under
  44 px are 40 px desktop buttons.
- Keyboard: skip link first, focus visible, mobile language menu, FAQ and the card shelf work.
  `/` follows the language chosen by a click (`wp_locale` is set only then).
- The error page was checked at 360 by stopping the API.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (500), auth API tests (10), `pnpm build`: pass.
  The build prints AVIF "not supported" warnings for the static imports; files are served as is.

## Lighthouse, mobile preset, production build, `/uk`

The machine was loaded: load average about 12 on 4 cores.

| Metric      | Runs                 | Median |
| ----------- | -------------------- | ------ |
| Performance | 96 / 90 / 87         | 90     |
| LCP         | 1.36 / 1.37 / 1.37 s | 1.37 s |
| CLS         | 0 / 0 / 0.042        | 0      |
| TBT         | 233 / 383 / 514 ms   | 383 ms |

Accessibility, best practices and SEO: 100 in every run. Page weight 590 KiB. The brief sets no
score for the home page; its LCP (2.0 s) and CLS (0.05) limits for guest pages are met.

## Open

- Owner: legal pages are drafts and are not linked. Their links belong in the footer
  (`components/landing/page-shell.tsx`) once approved.
- Prices are read from the plan seed in `config/`. A price changed in the database is not shown
  until the public prices endpoint of the billing package is wired in.
- Couple prices follow the page language (uk UAH, pl PLN, en USD). Studio plans are USD only.
- The pages describe the table finder, print, budget and timeline: confirm their web screens are
  merged before launch.
