# P0b: web shell, conventions for UI packages

All paths are under `apps/web/src`. `/dev/ui` shows every primitive and state, `/dev/ui/frame` the full
navigation with a sample home. Both need `UI_GALLERY=on` in a production build.

## Adding a section
1. Route under `app/app/w/[id]/<path>/` (studio: `app/studio/<path>/`).
2. Set `ready: true` in `lib/nav.ts`. Policy (`access`) and feature flags already filter the menu.
3. Client components: wrap the section layout in `<ClientMessages namespaces={['guests']}>`.
4. Server data: `requireUser()`, `requireWedding(id)`, `listWeddings()` from `lib/server/session.ts`
   (cached per request), otherwise `apiGet` from `lib/server/api.ts`.
5. Loading: `loading.tsx` with `components/status/page-skeleton`. Never above a public page that can
   404: a streamed loading screen turns `notFound()` into status 200 (so there is no root one).
6. Settings: one folder per section under `settings/`, one entry in `SETTINGS_NAV`.

## Data layer (cabinets only; guest pages use plain `api()`)
- Server components load the first data; TanStack Query 5 owns what changes in the browser.
  Pass server data as `initialData`. `AppProviders` is already in the `/app` and `/studio` layouts.
- List edits: `useOptimisticMutation({queryKey, mutationFn, apply})` in `lib/query/optimistic.ts`.
- A failed mutation raises an error toast by itself. Forms that show the error in place pass
  `meta: {silent: true}` and use `useErrorText()` with `InlineError`.
- A 401 anywhere reloads to `/login?next=`. `AppProviders` calls `/auth/me` to slide the session.
- Edit forms: `useUnsavedChanges(dirty)`; in-app links that may lose edits are `GuardedLink`.
- After a mutation that changes server-rendered data call `router.refresh()`.

## Primitives (`components/ui`)
Button, ButtonLink, TextLink, IconButton, Field, Input, Textarea, PhoneInput, PasswordInput,
SearchInput, DateField, TimeField, Select, Checkbox, Switch, RadioGroup, Segmented, Stepper, Tabs,
NavTabs, Chip, Badge, Tag, ResponseStatus, Tooltip, Popover, Menu, Dialog, ConfirmDialog, Sheet,
Table parts, `useToast`, Meter, EmptyState (`level={1}` when it is the page), Skeleton, Notice,
InlineError, PageHeader, SectionHeading, Monogram, Wordmark.
- `trigger` props take one focusable element. `MenuItem asChild` takes exactly one child.
- `cx` only joins: do not override a utility a component already sets, add a prop instead.
- Put controls inside `Field`; it wires id, hint, error and `aria-invalid`.
- Grid or flex parents of long content need `grid-cols-1` or `min-w-0`, or phones zoom out.
- Anything that injects `<style>` needs the nonce (`useNonce()` from `ui/nonce`); CSP blocks it otherwise.

## Look
- Colours, type, radius, shadows, breakpoints (`md` 900px, `lg` 1280px) come from `styles/tokens.css`.
  No raw colours and no default Tailwind palette.
- Motion: CSS only (`ease-spring-press|standard|sheet`, `--duration-*`, `.anim-*`); reduced motion
  is handled in `styles/base.css`. No animation library is installed yet.
- Icons: lucide at 16/18/20, stroke set globally. Ornament: `OliveBranch`, `Sprig` (couple screens).
- Page: `PageHeader` then content; layout follows `design/system.md`.

## Text
- `messages/<uk|pl|en>/<namespace>.json`, ICU plurals, no exclamation marks. Join a one-letter
  preposition to the next word with U+00A0 in headings. Dates: `lib/format.ts`.

## Fonts
- Whitelist and pairs: `config/fonts.ts`. Cabinet fonts load from the root layout.
- A template page imports only its own file: `@/styles/fonts/<key>.css`, and uses the family plus
  `'<family> Fallback'` (size-adjusted, no shift).
- After changing the whitelist: `pnpm build:packages && node apps/web/scripts/fonts.mjs`
  (with a directory of unpacked `@fontsource` packages it also copies woff2 files).

## Gaps left on purpose
- `/app/new` is a placeholder for the wedding wizard; overview has only the date and countdown.
- No change-password or session-list endpoint: settings sends a reset link and signs out this device.
- Studio frame uses the first studio; choosing between several belongs to the studio package.
- `UI_GALLERY` is not in `.env.example` (outside this package's paths).
- While a `Select` list or menu is open axe reports Radix's own portal patterns
  (`aria-hidden-focus`, `region`); focus stays in the list.

## Checked
`pnpm lint typecheck test build`; Playwright at 360/768/1440 for every page and `/dev/ui`; axe on
pages, open surfaces and form errors; keyboard-only register, sign out, sign in, forgot; CSP and
console clean with surfaces open; CLS 0.000 with fonts delayed 700 ms.
Not checked: WebKit/iOS Safari and a real phone, screen readers, Lighthouse, `pnpm test:api`.
