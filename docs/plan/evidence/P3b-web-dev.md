# P3b web and P1 fix round 1

Branch `feat/p3b-web`, `WP_SLOT=4`. Base: `feat/initial-build` at 2656af1. Nothing committed.

## Checks

`pnpm lint`, `pnpm typecheck`, `pnpm test` (446 passed), `pnpm build`: pass.

Chromium against the production build, slot 4 demo data, at 360, 768 and 1440: axe clean on send
(list, card, next family, reminders), guests, household panel, split, merge, export, overview,
change feed, unsubscribe, RSVP states; pl and en at 360 for send, change feed and account.
One axe finding (session row "sign out" name) fixed in all three languages; rescanned clean.

Walked by hand (scripts): next family copy, confirm, advance; bulk e-mail progress; export
download; Back closes the panel; Back asks on unsaved input; wizard Back and Forward per step;
household 409 (answers and phone changed underneath, name edit kept, both saved); offline save
fails at once and is not replayed; draft survives reload; RSVP draft restore, plus-one removal,
second family link in the same browser, deadline passing while the form is open; unsubscribe and
resubscribe without a session; wrong current password, then change.

## P1 fix round 1

All items of P1-qa.md handled in the web app. Drafts never hold dietary text. Guest drafts live
on the device, cabinet drafts in the tab, both for 24 hours. Tests: `test/cabinet-drafts.test.ts`.

## P3b

- `/app/w/[id]/send`: statuses, per-family channels, "sent?" prompt, bulk mark and e-mail, one by
  one mode, reminders, schedule, message text. `test/send.test.ts`.
- Split, merge, per-household history, export with dietary as a separate choice.
- Account: e-mail preferences, change password, sessions. `/unsubscribe/[token]`.
- `/app/w/[id]/overview/changes` with filters and unread marks.

## Outside owned paths

`components/shell/cabinet-shell.tsx` (long names, short settings label), `messages/*/nav.json`,
`i18n/messages.ts` (feed namespace), `app/icon.tsx`, `components/settings/account/`.

## Gaps

- Custom message text applies to web sending only; API e-mail ignores `content.<locale>.shareText`.
  The site endpoint is not in this branch yet (404 tolerated), so editing it was not exercised.
- The sticky invitation card from QA lives in `components/invitation/` (not owned).
- `/g/<unknown>` has no page title (`app/g` not owned).
- `seating.json` and `mail.json` still name the dinner differently from the guest page.
- navigator.share, messenger deep links and the Viber fallback were not tried on a real phone.
- Remaining small targets: shell skip link and identity link (existing), segmented controls 40px
  inside a 44px track.
