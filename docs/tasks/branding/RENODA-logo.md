# Renoda wordmark

> Superseded on 2026-12-08 by the owner's lowercase wordmark and icon: see `S2-brand-mark.md`. Kept as history.

## Design rationale

- **Wordmark only**: the uppercase name RENODA, no pictogram. It sits where the old plain-text name was (the
  headers used `text-3xl font-bold` in emerald, or a lowercased name in the vendor and admin headers).
- **Outlined, not typeset**: `index.html` and `styles.css` name Inter, but no font file is loaded, so text would fall
  back to the system font. The letters are therefore drawn as stroked SVG paths (geometric sans, constant 3.6-unit
  stroke on a 24-unit cap height, flat terminals, mitred joins, circular O and D). It renders identically on every
  device, needs no font dependency and scales without hinting artefacts. Letter spacing is wide (about a quarter of
  the cap height) for a calm, architectural feel that suits the warm neutral palette.
- **One detail**: the A has no crossbar. A single copper dot sits where the bar would be, like a marker dropped into
  a room to place a piece of furniture (it also reads as a pendant light under a roofline).
- **Colour**: letters are `currentColor`; the dot is `var(--color-copper-500)` (theme token; falls back to
  `currentColor`). Customer header: `text-emerald-600`; vendor header: `text-ink-900`; admin header: `text-white` on
  `ink-950`; auth pages: `text-ink-950`. `mono` makes the dot `currentColor` as well.
- **Favicon**: `apps/web/public/favicon.svg`, a rounded ink-950 square with a cream R in the same stroke style and a
  copper dot in the bowl's counter. `index.html` links it.

## Usage

```tsx
import { RenodaLogo } from '../components/brand/RenodaLogo';

<RenodaLogo size="lg" className="text-white" />   // sm 14 px, md 18 px, lg 24 px, xl 32 px cap height
<RenodaLogo mono label="Renoda ana sayfa" />       // single colour / custom accessible name
```

The SVG has `role="img"` and `aria-label="Renoda"`. When wrapped in a link, the link also carries
`aria-label={t('app.name')}`.

## Files changed

- New: `apps/web/src/components/brand/RenodaLogo.tsx` (+ `RenodaLogo.test.tsx`), `apps/web/public/favicon.svg`.
- Removed: `apps/web/src/components/ui/BrandMark.tsx` (the emerald "R" tile) and replaced everywhere by the wordmark.
- Headers: `layouts/AppLayout.tsx` (desktop and phone bars), `layouts/VendorLayout.tsx`, `layouts/AdminLayout.tsx`.
- Auth and account pages: `auth/GuestGate.tsx`, `pages/ProfilePage.tsx`, `pages/auth/LoginPage.tsx`,
  `VendorInvitePage.tsx`, `AdminInvitePage.tsx`, `ForgotPasswordPages.tsx`.
- `apps/web/index.html`: favicon link.
- Leftover brand text: CSV download names (`keyif-*.csv` to `renoda-*.csv`: API admin audit log, vendors, team,
  insights, vendor import template; web stock template), code comments ("Keyif team"), `apps/web/package.json`
  description, `styles.css` comment, `e2e/auth.spec.ts` stale heading name.

## Inventory notes

- Already Renoda on `origin/main` (no change needed): `index.html` title, web i18n `app.name` (en/tr), all API mail
  subjects and bodies in `mail.service.ts`, mobile `app.config.ts` display name and the iOS permission strings.
- Kept on purpose: package names `@keyif/*`, database names, bundle ids `com.keyif.app`, `slug`/`scheme: 'keyif'`,
  localStorage keys (`keyif.*`), cookie `keyif_rt`, `window.__keyifHostReceive`, SQL function `keyif_search_query`,
  seed e-mail domains (`*.keyif.local`) and the `MAIL_FROM` default domain.
- Mobile (not changed): the Discover tab header in `apps/mobile/src/app/(tabs)/index.tsx` renders the native
  `BrandMark` tile plus the `app.name` text. It could use the same wordmark (as an `react-native-svg` port of the
  same paths) in a follow-up.

## Screenshots

Scratch stack (database `keyif_logo_e2e`, Redis DB 10, API 3171, web 5341), repo seed; dropped afterwards.
In `docs/tasks/branding/screenshots/` (desktop 1440 px, phone 390 px, 2x):

- `commerce-home-desktop.png`, `commerce-home-phone.png`
- `vendor-dashboard-desktop.png`, `vendor-dashboard-phone.png`
- `admin-dashboard-desktop.png`, `admin-dashboard-phone.png`
- `auth-login-desktop.png`, `auth-login-phone.png`
