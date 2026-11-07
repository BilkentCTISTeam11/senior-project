# 62 — Web phone tab bar matches the mobile app (no "Ara" tab)

ClickUp: z8tj1huz90. Owner request 2026-11-04: on a phone, the web's bottom menu bar has an "Ara" (search) tab that
the mobile app does not have; the web should look the same as the app.

## Before
- Web, phone (`apps/web/src/layouts/AppLayout.tsx` `tabs`, `md:hidden` bottom nav): Keşfet · **Ara** · Odalarım · Mesajlar · Profil.
- Mobile app (`apps/mobile/src/app/(tabs)/_layout.tsx`): Keşfet · Odalarım · Mesajlar · Profil.

## Change
- Remove the `/search` entry from `tabs`; the grid becomes 4 columns. Unused `Search` icon import removed.
- Unchanged: the md+ header search bar; the phone search bar on Keşfet (`DiscoverPage.tsx:66`, same as the app's
  `discover-search` field) which navigates to `/search?q=…`; the `/search` route and its page.

## Tests
- `e2e/phone-nav.spec.ts`: phone — the tab bar links are exactly Keşfet, Odalarım, Mesajlar, Profil (no "Ara"), and
  the Keşfet search field submits to `/search?q=koltuk`; desktop — the header search bar is still visible.
- Evidence: `62-evidence/phone-tab-bar-mobile.png`, `62-evidence/header-search-desktop.png`.
