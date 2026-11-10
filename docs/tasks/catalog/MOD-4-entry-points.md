# MOD-4: Entry points for the modular configurator (product page, cards, catalogue, native app)

ClickUp: `z8tj1hu2e3`. Parents: [MOD-00](MOD-00-modular-configurator.md) rev 2.6, §5.1 and D4 (separate module cards with
a "Modüler" badge), and [MOD-3](MOD-3-configurator.md) rev 2, §4a (the native gap).

- **Status:** spec rev 2, 2026-11-07, docs only. Rev 1 had an independent architect review (APPROVE WITH CHANGES,
  4 major, 4 minor, 2 nits), all applied (§7). The owner gave the go on 2026-11-07 ("MOD-4 giriş noktaları").
- **Depends on:** MOD-3b (PR #83) merged. Paths below are from feature/mod-3b and are re-verified when the branch is cut.

## 1. Scope
Users can reach the configurator from every place they see a module product:
- product page (web);
- shop listing card;
- editor catalogue card;
- the native product screen.

From the configurator, "Odaya yerleştir" works in the native app as well as on the web.

Out of scope:
- collapsing a series into one catalogue card (Later, D4);
- seeding Bagley (MOD-5);
- turning the flag on (owner).

## 2. API: one per-product field
- `ProductCardResponse` and `ProductDetailResponse` (`apps/api/src/catalog/dto/product.response.ts`) gain
  `modular: { systemId: string, slug: string, name: string } | null`. `name` is the system's single name, shown as is
  in both locales. The precedent is `ProductCardResponse.family`.
- **Filled by one batched query per page** (list, batch) or per product (detail):
  `modularSystemProduct.findMany({ where: { productId: { in: ids }, system: { status: 'ACTIVE' } }, select: { productId, system: { select: { id, slug, name } } } })`.
- **Rule:** with `MODULAR_ENABLED` off, the query is **skipped entirely** (no DB hit) and `modular` is always
  `null`. With the flag on, it is `null` unless the system is ACTIVE.
  - DRAFT and HIDDEN systems give `null` on card, list, batch and detail, and that payload is byte-identical to a
    non-modular product's.
  - `published_rev` is irrelevant here: only the id, slug and name of an ACTIVE system are read. A product maps to at most one system
  (MOD-1b §2), so there is never more than one entry per product.
- **Visibility:** products are already filtered by `PUBLIC_PRODUCT_INPUT`, and the field adds only the system's public
  id, slug and name. A system that is not ACTIVE is never named.
- **OpenAPI:** the api-client is regenerated, and the web and mobile consumers pick up the field.
- **Cost:** one indexed query per page. It uses the `modular_system_products` product partial unique indexes from
  MOD-1b §2; this is verified when implementing. A test asserts there is no N+1.
- **Caching:** there is no server cache. Clients cache lists via React Query (staleTime 5 min). A flag flip or a
  hidden system therefore takes up to that long to show; this is accepted, because flips are rare and ops-driven
  (§3.2).

## 3. Web
### 3.1 Product page (`pages/ProductPage.tsx`)
- **Block:** when `p.modular` is set, a block sits above the actions grid (desktop) and in the sticky bar (phone). It
  says "Bu ürün *{name}* modüler serisinin parçası" and has a **Yapılandır** button. The button navigates to
  `/configure/{slug}?from={p.id}`.
- **"Odaya yerleştir"** stays as it is and places the single module (D4).
- **Accessibility:** a 44 px button with a label; on phone the sticky bar keeps both actions reachable.

### 3.2 Shop card (`components/catalog/ProductCard.tsx`) and editor card (`editor/sheets/CatalogSheet.tsx` `renderCard`)
- **Badge:** a "Modüler" badge in the existing badge column when `card.modular` is set, using
  `catalog.modularBadge` (tr/en). In the editor it also requires the store's `modularEnabled`, so a session with the
  flag off never shows the badge or the choice.
- **Editor card tap:** the MOD-3b temporary flow (by-product request on tap, 404 cache, the `MOD-4 replaces this`
  marker) is replaced. The card's `modular` field decides it with no extra request:
  - modular (and `modularEnabled`) → the "Tek ürün ekle / Yapılandır" choice;
  - otherwise → the normal add.
- **Stale card data:** the configure action trusts the card only for navigation. If a card is stale (the system has
  since been hidden or the flag turned off), the sheet opens and shows the configurator's existing not-found state.
  A test covers a stale non-null card with a 404. A stale null card simply adds the single product.
- **Removed:** `NOT_MODULAR`, `fetchModularByProduct` (from the catalogue only; the configurator's `?from=` still
  uses it) and their tests. The choice modal and its testids (`modular-choice`, `choice-single`,
  `configure-product`) stay.

## 4. Native app (`apps/mobile`)
### 4.1 Configurator screen
- **New route:** `src/app/product/[slug]/configure.tsx`, modelled on `ProductViewer.tsx` / `product/viewer.ts`.
- **WebView:** loads `${WEB_URL}/embed/configure/{systemSlug}?host=app&lng={tr|en}&from={productId}`, with
  `createWebViewTrust(originOf(WEB_URL))`, `originWhitelist` and `onShouldStartLoadWithRequest`, as the product
  viewer does.
- **Messages:** `ready` hides the loader; `error` shows the message with a retry. `nav` is handled as in §4.2. No
  other message is accepted.
- **Origin:** messages are accepted only from the trusted origin, with the frame/source check of `viewer.ts`.
- **Nav targets:** the configure screen accepts only `placeCompose` and `/p/{slug}`. Every other target, including
  `close`, is ignored; it never pops the app navigator.
- **URL inputs:** `systemSlug` and `from` are validated (slug pattern, UUID) before the URL is built. Host mode is
  `app`.
- **Product screen** (`src/app/product/[slug].tsx`): a **Yapılandır** button next to `place-in-saved-room`, shown when
  `product.modular` is set (44 pt, accessibility label). It pushes `/product/[slug]/configure`.
- **i18n:** add `modular.*` keys in tr/en to the pair that `apps/mobile/src/i18n/index.ts` imports
  (`src/i18n/locales`). The implementer confirms whether `apps/mobile/locales` is a duplicate or is used elsewhere.

### 4.2 "Odaya yerleştir" from the configurator
- **Message:** the configurator posts `{type: 'nav', path: '/rooms?place=<productId>&compose=<draft>'}`.
- **`mapWebPathToRoute`** (`src/editor/bridge.ts`) gains a `/rooms` branch:
  - `place` must be a UUID and `compose` a string of at most `COMPOSE_PARAM_MAX` (2048) chars. The app imports the
    constant from `@keyif/scene-schema`; it does not decode the draft, because the editor does that.
  - **Order of checks:** `place` is validated as a UUID (`isValidDesignId`-style). `compose` must be present and at
    most `COMPOSE_PARAM_MAX` chars **after URL-decoding**, matching `decodeComposeDraft`.
  - The result is a new target, `{kind: 'placeCompose', productId, compose}`.
  - Plain `/rooms`, and `/rooms?place=` without `compose`, keep today's `close` behaviour. Tests cover both.
  - The `NavTarget` union change updates every exhaustive switch: the editor screen and the new configure screen.
- **Navigation:** the configurator screen routes `placeCompose` to the existing room chooser
  (`/product/[slug]/place`) with `compose` as a search param.
- **Guests:** a guest goes through `/auth/gate` with
  `returnTo = /product/{slug}/place?compose=<enc>`, percent-encoded inside the `returnTo` param.
  - An over-long `compose` is dropped before `returnTo` is built.
  - `place.tsx:25` and `new.tsx:28` today use `/product/{slug}`, which drops it; both are fixed.
  - Test: guest → gate → back, with `compose` intact.
- **Room chooser** (`place.tsx`): it reads `compose` from `useLocalSearchParams` and checks its length there.
  `open(id)` pushes `/editor/{id}{place}&compose=…`.
- **One helper for every new-room path.** `placementSearch(place, compose)` (in `rooms/placement.ts`), together with
  extended `newRoomEditorSearch` and `aiConfiguratorPath`, carries `compose` through every new-room branch:
  `/rooms/new`, `/rooms/configurator`, `/rooms/templates`, `/rooms/capture` and `/rooms/ai-configurator`
  (`new.tsx` :28/:42/:76/:110/:148), and on into the final `editorUrl`. Each branch is tested.
- **Editor screen** (`src/app/editor/[designId].tsx`): reads `compose` from `useLocalSearchParams`, checks the length
  cap, and passes it to `editorUrl`.
- **`editorUrl`:** gains a `compose` option (URL-encoded). The web editor then opens the sheet prefilled and never
  adds anything by itself (MOD-3b).
- **Editor bridge:** while the editor is embedded in the app, a `nav` to `/rooms?…compose` from the editor sheet is
  not expected. If it ever comes, the editor closes, as today.

## 5. Tests
- **API:**
  - `modular` is null with the flag off, null for a DRAFT or HIDDEN system, and set for an ACTIVE system;
  - list, batch and detail all carry it;
  - one query per page (no N+1), and no DB query at all when the flag is off;
  - the api-client is regenerated and its check passes.
- **Web unit:**
  - the product page block shows and links correctly, and is absent when `modular` is null;
  - the badge appears on both cards;
  - an editor card tap makes no by-product request, and only `modular` cards get the choice;
  - a stale non-null card with a 404 opens the not-found state;
  - a session with the flag off shows no badge or choice.
- **Mobile unit** (jest, `apps/mobile`, with the existing `__tests__` helpers):
  - `mapWebPathToRoute` handles `/rooms?place&compose`, with a bad UUID and an over-long `compose`;
  - `editorUrl` carries `compose`;
  - the place screen threads `compose`;
  - the configurator screen accepts only `ready`/`error`/`nav` from a trusted origin, and ignores `close` and
    unknown targets;
  - the placement helper carries `compose` across all five new-room branches;
  - the guest `returnTo` round trip.
- **Playwright web** (mobile + desktop, `E2E_REQUIRE_MODULAR=1`):
  1. product page → Yapılandır → configurator → Odaya yerleştir → room chooser → editor sheet prefilled;
  2. the shop and editor cards show the badge;
  3. an editor card tap gives the choice without a by-product request.
- **Phone test** (owner, reference iPhone, flag on in a test environment): product → Yapılandır → place → editor
  sheet prefilled → place group → save. The step list is written into the phone test list.

## 6. Risks
| Risk | Mitigation |
|---|---|
| Extra query on every catalogue page | One indexed query per page; null fast path when the flag is off. |
| `compose` lost through the native auth gate or the room creation | `returnTo` and the new-room flow carry it; unit tests. |
| Untrusted `nav` from the WebView | Trusted origin only; strict UUID and length checks; the draft is decoded only in the web editor. |
| Mobile locale duplication | Verify the canonical pair before adding keys. |

## 7. Review disposition (rev 1 → rev 2)
| Finding | Change |
|---|---|
| 1 flag-off DB hit, non-probing | §2: flag off skips the query; DRAFT/HIDDEN null and byte-identical; tests |
| 2 stale card data | §2 caching note; §3.2 `modularEnabled` AND, stale 404 not-found state, test |
| 3 compose lost on new-room branches | §4.2 one `placementSearch(place, compose)` helper across all five branches |
| 4 auth gate drops compose | §4.2 `returnTo` with encoded compose; `place.tsx` reads and validates it |
| 5 `mapWebPathToRoute` details | §4.2 order, decoded length, plain `/rooms` unchanged, exhaustive switches |
| 6 trust model | §4.1 accepted nav targets only; slug/UUID validation; host `app` |
| 7 mobile i18n | §4.1 `src/i18n/locales` |
| 8 tests | §5 jest, flag-off query, stale card, branches, `returnTo`, api-client |
| 9 naming, index | §2 `name`; index check |
| 10 product page | already consistent |
