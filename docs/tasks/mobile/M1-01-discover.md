# M1-01 — Discover (guest-first), catalog data layer, product card, favorites, auth gate, web e2e harness

Status: done (M1-01 commit)

Branch: `feature/mobile-m1` (stacked on `feature/mobile`, PR #5 open). SRS: FR-ACC-07/08, FR-MOB-01, FR-CAT-01/02/12,
FR-FAV-01, NFR-USE-07/08/09, NFR-LEG-05, NFR-PERF-11.

## Today (verified — read these first)

- `apps/mobile/AGENTS.md` (rules), `src/theme`, `src/ui` (Button, Chip/ChipRow, Card, EmptyState, Screen, AppBar,
  IconButton, Toast, Spinner), `src/i18n` (tr/en; groups `discover`, `catalog`, `favorites`, `gate`, `search` already
  copied from web), `src/api/client.ts` (`client` = openapi-fetch via `@keyif/api-client`, `unwrap`, `useMe`),
  `src/api/queryClient.ts`, `src/auth/session.ts` (`useSession`: status guest/authenticated), `src/auth/returnTo.ts`.
- API (types in `@keyif/api-client`): `GET /api/v1/categories` → `CategoryResponse[]` tree (`children`,
  `productCount`); `GET /api/v1/products?q,category,priceMin,priceMax,colour,material,style,vendor,city,has3d,sort,page,pageSize`
  → `ProductPageResponse {items: ProductCardResponse[], page, pageSize, total, facets}`; card fields `id, slug, name,
  price, currency, images[], thumbnailUrl, vendor, has3d, averageScore, reviewCount, …`; favorites
  `GET /favorites/ids`, `POST|DELETE /favorites/{productId}` (auth).
- Web reference: `apps/web/src/pages/DiscoverPage.tsx`, `components/catalog/ProductCard.tsx`,
  `catalog/favorites.api.ts` (optimistic toggle), `catalog/catalog.api.ts` (`formatPrice`), `auth/GuestGate.tsx`.
- Wireframes (Figma `FMctAMA9lFsTpxxYcjwdst`): `5:52` Discover, `245:850` Discover guest (inline sign-in card),
  `245:1094` Sign-in required (guest gate), component `4:46` ProductCard. Use the Figma MCP only if needed for layout;
  colours/typography come from `src/theme`.

## What to build

1. **Catalog data layer** `src/catalog/`: `useCategories()` (staleTime 5 min), `useProductsInfinite(filters)`
   (TanStack `useInfiniteQuery`, pageSize 24, `getNextPageParam` from `page*pageSize < total`),
   `formatPrice(amount, currency, locale)` (TRY → "12.400 ₺" in tr, "₺12,400" in en; unit-test both).
2. **ProductCard** `src/catalog/ProductCard.tsx`: 4:3 image area with **horizontal photo swipe inside the card**
   (FR-CAT-12, NFR-USE-09: horizontal swipe changes the photo and never navigates; vertical drags scroll the list —
   use a horizontal `FlatList`/pager with `pagingEnabled` inside the vertical list and make sure the gesture does not
   steal vertical scroll), page dots, `3D` badge when `has3d`, favorite heart (top-left), name (2 lines), vendor name,
   price. Images with `expo-image` (install via expo install) + `cachePolicy` memory-disk and a neutral placeholder.
   Tap on the card (not on a swipe) navigates to `/product/[slug]` — create a minimal placeholder route that shows the
   product name via `GET /products/{slug}`; M1-03 builds the real page. `accessibilityLabel` = "name, vendor, price".
3. **Discover tab** `src/app/(tabs)/index.tsx` replacing the placeholder: header with BrandMark + app name and a
   search field look-alike that navigates to `/search` (route placeholder until M1-02 — a screen with a title and
   the text field is fine, but **no dead controls**); guest-only inline sign-in card (wireframe 245:850) with a
   Sign in button → `/auth/login?returnTo=/`; category `ChipRow` ("All" + top-level categories) filtering the grid;
   2-column infinite grid (`FlatList numColumns={2}`, pull-to-refresh, footer spinner, empty and error states with
   retry); the "prices are vendor-supplied; Keyif does not sell" note at the end of the list (NFR-LEG-05, reuse the
   web copy key). Keep scroll performance smooth: memoised cards, `getItemLayout` where possible,
   `removeClippedSubviews` on Android.
4. **Favorites** `src/catalog/favorites.ts`: `useFavoriteIds()` (enabled when authenticated), `useToggleFavorite()`
   optimistic like web. Heart on a guest → **auth gate** (below) with returnTo the current route; after sign-in the
   pending favorite is **not** auto-applied (keep it simple) but the user comes back to where they were.
5. **Auth gate** `src/auth/requireAuth.ts` + screen `src/app/auth/gate.tsx` (wireframe 245:1094): title/body from
   `gate.*` keys per feature (`rooms`, `favorites`, `messages`, `profile`), buttons "Sign in" (→ login with returnTo),
   "Create account" only if a register route exists (it does not yet → leave it out, NFR-USE-08), "Keep browsing"
   (back). The My Rooms and Messages tabs show this gate for guests instead of their placeholder (FR-ACC-08).
6. **Web e2e harness for the mobile app** `apps/mobile/e2e/web/`: `playwright.config.ts` (baseURL
   `http://127.0.0.1:8081`, project `phone` = 390×844, `isMobile`, `hasTouch`, locale `en-US`; `reuseExistingServer`
   — Metro is already running, do not start it), add `@playwright/test` (same version as apps/web) as a mobile
   devDependency and script `test:e2e:web`. Specs: `session.spec.ts` (guest → sign in admin@keyif.local/<former dev admin default> →
   profile shows name + plan → reload keeps session → sign out → guest) and `discover.spec.ts` (guest sees sign-in
   card + products; category chip filters; scroll loads a second page; card photo swipe does not navigate; tapping a
   card opens `/product/<slug>`; guest heart → gate → sign in → back on Discover; signed-in heart toggles and
   persists after reload). These must not be picked up by jest or the root vitest run.
7. **Maestro** `apps/mobile/e2e/maestro/discover.yaml`: launch → Discover shows products → swipe a card photo →
   tap a card → product placeholder → back.
8. i18n: every new string in both locale files (`mobile.*` for mobile-only keys); key-parity test stays green.

## Tests / Verify

- Jest: formatPrice, infinite pagination param, favorites optimistic update + rollback, requireAuth returnTo,
  ProductCard (swipe changes index without calling navigation; press navigates).
- `pnpm test`; `npx eslint apps/mobile --max-warnings 0`; mobile typecheck; `expo export --platform ios|web`.
- `pnpm --filter @keyif/mobile test:e2e:web` (both specs green against the running Metro + API).
- Do not restart servers in tmux window `keyif:servers`. Do not commit. Report files, test output, and what I should
  check by hand on the phones (scroll smoothness, swipe vs scroll).
