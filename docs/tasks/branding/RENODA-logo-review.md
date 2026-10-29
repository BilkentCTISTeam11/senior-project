# Review: feature/renoda-logo (43d044a, base f63e42f)

Reviewer: code review, 2026-10-29. The branch was not modified; this file is the only addition (uncommitted).

## Summary

A clean, well-scoped change. The wordmark component is small, self-contained and tested; every `BrandMark` use in the
web app was replaced and nothing else depended on it; the CSV rename aligns the API with filenames the web client was
already using. No internal identifier was renamed. No blockers.

## Checks run (all in the worktree)

| Check | Result |
| --- | --- |
| `apps/web` `pnpm typecheck` (`tsc -b` + e2e tsconfig) | pass, no errors |
| `eslint --max-warnings 0` on brand, layouts, auth pages, ProfilePage, auth.spec | pass |
| `apps/web` vitest (excluding e2e) | 93 files, 943 passed, 1 skipped |
| `apps/api` vitest `src/vendor src/admin` (the touched controllers) | 8 files, 112 passed |

## Verified

**BrandMark removal.** `apps/web/src/components/ui/BrandMark.tsx` is deleted and no web source references it
(remaining hits are the separate mobile `BrandMark` in `apps/mobile/src/ui`, which is untouched and unaffected, plus
old task docs). All nine call sites (GuestGate, ProfilePage, Login, ForgotPassword x5, VendorInvite x2,
AdminInvite x2) swap one decorative element for another in the same position with the same margin class. No props,
handlers or links were attached to the old component, so nothing functional was lost.

**Links, focus, accessibility.**
- Header logos stay `NavLink`s to `/`, `/vendor`, `/admin` and now carry `aria-label={t('app.name')}`. The inner
  `svg role="img" aria-label="Renoda"` repeats the same name; harmless (the link name is computed from its aria-label).
- On the auth pages and gates the logo is a non-interactive image named "Renoda" followed by the `h1`. The old tile
  was `aria-hidden`; announcing the brand once is acceptable and arguably better.
- `Discover` still has its sr-only `h1` with `app.name`, so the changed `auth.spec.ts` assertion
  (`heading name: 'Renoda'`) is valid. (The previous `'Keyif'` was a stale name.)
- Focus: no logo-specific focus styles are removed; the link keeps the global focus behaviour.
- Contrast: `text-emerald-600` (#47664a) on `ink-50` for the customer header is a darker, safer choice than the old
  emerald-500. White on ink-950 for admin and ink-900 on white for vendor are fine; the copper dot is decorative.

**Phone width / overflow.** The wordmark is 117 px wide at `md` (customer phone bar), 156 px at `lg`. The phone
screenshots for admin and vendor (390 px) show the logo, badge, avatar and sign-out button fitting on one row without
overflow. The customer phone bar is logo plus a right-aligned action group, so there is more room than admin.
`shrink-0` on the svg prevents squashing.

**SVG correctness.** Strokes are clipped to a 24-unit cap-height rect, and every stroked extent (O circle r10.2 +
stroke 1.8 = 4..28, D bowl, E bars) lands exactly on the clip edges, so no letter is cut. `useId()` gives a unique clip
id per instance (several logos on one page, and the colon-containing React ids work inside `url(#...)`; the
screenshots confirm rendering). `currentColor` makes it follow dark and light headers. `var(--color-copper-500,
currentColor)` exists in `styles.css` (#c17d40). The unit tests cover role, label, sizing, colour and the `mono`
variant.

**Favicon.** `public/favicon.svg` plus a `<link rel="icon" type="image/svg+xml">`. Vite serves `public/` at the root so
`/favicon.svg` resolves. Fine. (SVG-only icons are not used by iOS home-screen add; not a regression since none existed.)

**CSV filenames.** Changed in six API places and the web stock template. Whole-repo grep (apps, packages, infra,
docs, `.github`, mobile, e2e) finds no remaining `keyif-*.csv` and no test, client or importer that asserts on the
old names:
- API e2e tests call the `export.csv` routes and read the body only; none checks `content-disposition`.
- The web `apiDownload(...)` calls for the admin and vendor pages already passed `renoda-*.csv` names, so this brings
  the server header into agreement with the client, which is an improvement.
- Mobile has no references to these CSV names.
- The import path only reads uploaded files by multipart, never by these names.

**Identifiers not renamed.** The diff's removed lines containing "keyif" are exactly: CSV filenames, code comments
about "the Keyif team", the web `package.json` description (the package `name` `@keyif/web` is unchanged), a CSS
comment and the stale e2e heading. No `@keyif/*` package, `keyif.*` localStorage key, `keyif_rt` cookie,
`__keyifHostReceive`, SQL name, DB name, bundle id, scheme or `KeyifCapabilities` module was touched.

## Findings

No blockers.

1. nit - `apps/web/src/styles.css`: the comment now says `Figma "Renoda Web Design"`. If the actual Figma file is
   still named "Keyif Web Design" the comment now points at a file that does not exist by that name. Check and revert
   that single comment if so.
2. nit (out of scope, pre-existing) - `apps/mobile/e2e/maestro/*.yaml` (configurator, discover, session, search,
   rooms, account, editor-spike) assert `visible: "Keyif"`, while mobile `app.name` and `app.config.ts` already say
   "Renoda" on `main`. The flows look stale independent of this branch. Worth a follow-up ticket, not a reason to hold
   this PR; the branch did not touch mobile.
3. nit - `RENODA-logo.md` is accurate. Optionally list the `aria-label` duplication (link plus svg) so the next person
   does not "fix" it.
4. suggestion for later - the logo is in the markup of nine pages as a repeated `<RenodaLogo size="lg"
   className="mb-6 text-ink-950" />`. If an auth layout wrapper already exists, hoisting it would remove that
   duplication. Not needed for this change.

Nice touches worth keeping: outlined letters so there is no font dependency, `mono` variant, `useId` clip ids, and
a unit test that pins accessible name and colour behaviour.

## Verdict

APPROVE
