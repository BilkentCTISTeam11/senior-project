# M4-01 — "Place in a saved room": product → room/design picker → editor with the product placed (web + mobile)

Status: done (M4-01 commit)

Branch `feature/mobile-m4` (branched from `feature/mobile-m3`, which is in PR #9). SRS: FR-DSN-24 (send a product into
the editor from the product detail view, opening the user's saved room or prompting for one where none exists;
**obeys the placement quota**), FR-DSN-02, FR-SUB-10, NFR-USE-08 (no control that cannot succeed).

## Decisions (made by the product owner — do not change)

- Web editor changes stay **minimal and isolated**. Dilara's open branch `feature/editor` rewrites large parts of
  `apps/web/src/editor/*` (including `EditorPage.tsx` and `editor.store.ts`).
  - The `?place=` logic goes into a **new file** `apps/web/src/editor/usePlaceProduct.ts`.
  - `EditorPage.tsx` gets at most a few lines: call the hook and render its notice.
  - **Do not touch `editor.store.ts`, `CatalogSheet.tsx` or any `three/*` file.**
- The web rooms page gets the picker; `feature/editor` does not touch `RoomsPage.tsx`.

## Today (verified — read these first)

- Web product page `apps/web/src/pages/ProductPage.tsx` already has "Place in room" buttons that do
  `navigate('/rooms', { state: { placeProductId } })`. `pages/RoomsPage.tsx` **ignores** that state today.
  `catalog.no3dCannotPlace` covers products without a model.
- Web editor:
  - `EditorPage.tsx` reads `designId` from `useParams` and knows `loaded` (store `designId === designId && scene`).
  - `editor.store.ts` `addItem(product, position?)` drops the product at the room centre and returns the id. It is a
    no-op without `asset.glbUrl`.
  - `sheets/CatalogSheet.tsx` shows the quota pattern:
    - fetch with `fetchProductsBatch([id])` (it applies the touch-tier mobile GLB mapping);
    - refuse without `glbUrl` (`editor.no3dModel`);
    - enforce `me.entitlements.placementsPerDesign.limit` against `scene.items.length`.
- Web embed (`apps/web/src/embed/*`): inside the mobile WebView, `EmbedHost` blocks navigation that leaves `/editor/*`
  and forwards it to the host. Changing only the query string of `/editor/:id` stays inside the page.
- Web rooms flow: `RoomsPage.tsx` (rooms + designs, new design, quota → `/plans`), `RoomNewPage.tsx`,
  `RoomTemplatesPage.tsx`, `RoomConfiguratorPage.tsx` (both end with create design → `/editor/<id>`).
- Mobile:
  - `src/app/product/[slug].tsx` has a sticky bar with only "Visit vendor's store" today. `useProduct` returns
    `asset {glbUrl, mobileGlbUrl…}` or null.
  - `src/rooms/*` has rooms/designs hooks and actions from M3. `src/app/rooms/{new,templates,configurator}.tsx`
    create rooms and then design → `/editor/<id>`.
  - `src/editor/bridge.ts` has `editorUrl(WEB_URL, designId, { perf })` and `isValidDesignId`.
  - `src/app/editor/[designId].tsx` is the WebView screen.
  - `src/auth/requireAuth.ts` is the guest gate with `returnTo`.

## What to build

### Web

1. `apps/web/src/editor/usePlaceProduct.ts` — `usePlaceProduct(designId, loaded)`:
   - Reads `place` from the search params (must be a UUID, otherwise ignore it).
   - Once `loaded` is true, runs **once per design load** (ref guard):
     - fetch the product with `fetchProductsBatch([id])`;
     - if it has no `glbUrl` → notice `editor.no3dModel`;
     - if the placement limit is reached (same rule as CatalogSheet) → notice with a link to `/plans` (state
       reason quota);
     - otherwise `addItem(product)`.
   - Always removes `place` from the URL with `replace` (so a reload never adds it twice).
   - Returns `{ notice }`.
   - Export the pure decision function (`placeDecision(product, itemCount, limit)`) and cover it with vitest.
2. `EditorPage.tsx`: call the hook and render its notice using the existing `Alert` pattern. This is the only change in
   that file.
3. `RoomsPage.tsx` — when `location.state.placeProductId` (or `?place=`) is present:
   - Show a banner "Choose where to place <product name>" (fetch the name with `fetchProductsBatch`) with a cancel
     button.
   - Each saved design gets a "Place here" action → `/editor/<id>?place=<productId>`.
   - A room without designs → the existing new-design flow, then the editor with `?place=`.
   - No rooms at all → "Create a room" → `/rooms/new?place=<id>`.
   - `RoomNewPage` / `RoomTemplatesPage` / `RoomConfiguratorPage` forward `place` and append `?place=` to the final
     `/editor/<id>` navigation (one or two lines each).
   - Guests go through the existing auth gate with `returnTo` preserving `place`.
4. i18n (tr/en) for the new strings. Tests: vitest for `placeDecision` and a RoomsPage render with the banner.
   Playwright web e2e in `apps/web/e2e`: product page → Place in room → pick a design → the editor contains the
   product (e.g. the cost pill / summary lists 1 product) → reload does not add a second one.

### Mobile

5. **Product detail** sticky bar: add "Place in a saved room" **only when the product has a 3D model**
   (`asset?.glbUrl`); otherwise the action is absent. Guests → auth gate with `returnTo` back to the product.
6. **Picker** `src/app/product/[slug]/place.tsx` (modal):
   - Saved designs grouped by room (name, version, updated time) with a "Place here" row → `router.push('/editor/<id>?place=<productId>')`.
   - A room without designs → create a design, then open it the same way.
   - No rooms → an empty state with "Create a room" → `/rooms/new?place=<productId>`.
   - The rooms routes / templates / configurator forward `place` and open `/editor/<id>?place=<id>` after creating
     the design.
   - Room quota full → plans with reason (existing handling).
7. `editorUrl(…, { place })` passes a validated `place` query parameter. The editor screen reads it from its route
   params, validates it with `isValidDesignId` (UUID) and forwards it.
8. i18n tr/en. Tests:
   - jest: `editorUrl` with/without `place`, invalid `place` dropped, picker grouping, `place` forwarded through
     routes/templates/configurator.
   - Mobile web e2e (`e2e/web/place.spec.ts`): signed-in user with a template room → product with 3D → "Place in a
     saved room" → pick the design → the editor iframe URL has `place=` and the embedded editor shows the product
     (the cost pill is no longer `₺0` / the summary has 1 item).
   - A product without 3D shows no button.
   - Maestro `place.yaml` (iOS simulator).

## Out of scope

Placing at a chosen spot (it drops at the room centre like the catalog), messaging (M5), 3D product preview (M4-02),
any change to editor internals.

## Verify

- `pnpm test`; `pnpm lint` / `pnpm typecheck` (only the known web `Field.tsx:105` / `favorites.api.ts` failures
  allowed).
- `pnpm --filter @keyif/web test:e2e <your spec>` (desktop + mobile projects).
- Mobile: eslint, typecheck, jest, full `test:e2e:web`, and the Maestro flow on the booted simulator (Metro
  `http://localhost:8081`).
- Do not restart servers in `keyif:servers`. If the embedded editor looks blank, tell me: Vite may need `--force`.
  Do not commit.

Report the files (call out every web file and the number of lines changed there), test output, and what to check by
hand on the phones.
