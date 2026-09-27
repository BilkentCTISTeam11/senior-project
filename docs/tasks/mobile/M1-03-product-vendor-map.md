# M1-03 — Product detail + media viewer, vendor profile, map, favorites list

Status: done (M1-03 commit)

Branch `feature/mobile` (M0 merged to main in PR #5; M1-01/02 already on this branch). SRS: FR-CAT-03/08/13,
FR-VND-05, FR-MAP-01/03, FR-MOB-03/12, FR-FAV-03, NFR-USE-07/08, NFR-LEG-05. Wireframes (Figma
`FMctAMA9lFsTpxxYcjwdst`): `6:128` product detail, `136:827` media viewer, `14:356` vendor map, `18` profile
(favourites entry).

## Today (verified — read these first)

- `src/catalog/*` (ProductCard, `useProductsInfinite`, favorites, `formatPrice`), `src/catalog/searchState.ts`
  (`recordRecentlyViewed` — call it when a product page loads), `src/app/product/[slug].tsx` placeholder,
  `src/auth/requireAuth.ts` + gate, web e2e harness `apps/mobile/e2e/web`, Maestro flows.
- API: `GET /api/v1/products/{slug}` → `ProductDetailResponse {id, slug, name, description, price, currency,
  width, depth, height (metres), anchorType, colours[], materials[], styleTags[], images[], variants[] (price delta,
  colour/material/finish), vendor {… locations …}, category, asset {glbUrl, mobileGlbUrl, usdzUrl, …},
  externalUrl, averageScore, reviewCount, otherFromVendor[]}`; `GET /api/v1/vendors/{slug}` →
  `VendorProfileResponse {companyName, description, websiteUrl, contactEmail, averageRating, ratingCount,
  productCount, products[], locations[]}`; `GET /api/v1/map/locations?city&category&vendor` →
  `MapLocationResponse[] {id, name, address, city, district, latitude, longitude, vendor}`;
  `GET /api/v1/favorites` → product cards.
- Web reference: `apps/web/src/pages/{ProductPage,VendorPage,MapPage,FavoritesPage}.tsx`,
  `components/catalog/MediaViewer.tsx`. Map style: MapTiler streets-v2 when a key exists, otherwise
  `https://demotiles.maplibre.org/style.json` (root `.env` `VITE_MAPTILER_KEY` is empty — use
  `EXPO_PUBLIC_MAPTILER_KEY` if set, else demotiles).

## What to build

1. **Product detail** `src/app/product/[slug].tsx`: swipeable photo gallery with dots (tap → media viewer), name,
   price (+ selected variant's price delta), dimensions line "G × D × Y cm" (convert from metres), anchor type label,
   variant chips (colour dot for colour variants; selecting changes the displayed price), vendor block (name, city,
   rating "★ 4.6 (38)" or count only when < 3 ratings — FR-REV-07; tap → vendor page; "Show on map" →
   `/map?vendor=<slug>`), description, colours/materials/style tags, "More from this vendor" horizontal cards, the
   vendor-price/no-sale note. Header: back, share (React Native `Share` with the web URL
   `${WEB_URL}/p/<slug>`), favorite heart (gated for guests). Sticky bottom bar: **only actions that work today** —
   "Visit vendor's store" when `externalUrl` exists (opens the browser via `expo-web-browser` or `Linking`);
   "Place in a saved room" (M4), "Ask the vendor" (M5) and AR (M7) are **absent** (NFR-USE-08). Call
   `recordRecentlyViewed` on load. Loading skeleton, 404 state ("product not available") with back.
2. **Media viewer** `src/app/product/[slug]/media.tsx` (modal, full screen, dark): paged photos with pinch-zoom
   (react-native-gesture-handler + reanimated are installed; or a simple ScrollView zoom per page on iOS and a
   gesture-based zoom that works on Android), index "2 / 5", name + price, close. The 3D mode is **absent** until
   M4 (FR-CAT-13: modes not implemented are absent).
3. **Vendor profile** `src/app/vendor/[slug].tsx`: header (company, rating rule as above, product count), website
   link, description, locations list (tap → map focused on that location), products 2-column grid (ProductCard).
4. **Map** `src/app/map.tsx`: `@maplibre/maplibre-react-native` (install a version compatible with Expo SDK 57 /
   RN 0.86 / New Architecture; add its config plugin; this needs a native rebuild — do the iOS simulator rebuild
   yourself: `pnpm --filter @keyif/mobile exec expo run:ios --no-bundler`). Markers for `/map/locations`, clustering
   when dense (FR-MAP-01), filter chips for city and vendor (from params `?vendor=&city=`), fit bounds to markers,
   tapping a marker opens a bottom card (vendor name, address, "Directions" → Apple/Google Maps URL via Linking —
   FR-MAP-06, "View vendor"). Initial centre Turkey [32.85, 39.0] zoom 5.2 like web. **Expo web**: `map.web.tsx`
   using `maplibre-gl` (same style/markers, simpler UI) so the web e2e can open it. Entry points: Discover gets a
   "Map" chip at the end of the category row (like web), product/vendor pages link to it.
5. **Favorites list** `src/app/favorites.tsx` (auth-gated) opened from Profile (add a "Favourites" ListRow to the
   signed-in profile card): grid of favourited products, empty state explaining how to add the first one
   (FR-FAV-03). Un-favouriting from here removes the card (optimistic).
6. **Polish from M1-02 review:** in the filters sheet the colour/material/style chip rows start further right than the
   category/city rows — align all chip rows to the same left edge.
7. Tests: jest (dimension formatting, rating display rule, variant price, share URL, favorites screen empty/list);
   web e2e `product.spec.ts` (open product from Discover → gallery → media viewer → close; vendor link → vendor page →
   location → map with marker; guest heart → gate; signed-in favourite appears in Favourites and can be removed);
   Maestro `product.yaml` (open product, open media viewer, go to vendor, open map).

## Verify

`pnpm test`; `npx eslint apps/mobile --max-warnings 0`; mobile typecheck; `expo-doctor`; `expo export --platform
ios|web`; `pnpm --filter @keyif/mobile test:e2e:web`; Maestro flows on the rebuilt iOS simulator (JAVA_HOME=
$HOME/.sdkman/candidates/java/17.0.20-tem, PATH+=$HOME/.maestro/bin). Do not restart servers in tmux window
`keyif:servers` (tell me if Metro needs `--clear`). Do not commit. Report files, test output, the MapLibre version
chosen and anything to check by hand on the phones.
