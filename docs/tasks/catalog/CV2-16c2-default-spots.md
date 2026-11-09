# CV2-16c2 — Default ceiling spots for rooms created from scratch

Status: SPEC rev 7 (2026-11-03): owner O5 (lumen-scaled render brightness; dimming in the estimate), §11. Rev 6: review fixes §10 (closed-form cap, bounded layout, a11y). Rev 5: owner decision O4 (the low-light warning reads the room's current light, daylight included) and the implementation notes of §9. Rev 4: owner answered the last open questions (O1–O3). Rev 3: architect re-review (R1–R8). Rev 1 + architect
review (all points re-checked against the code, review log §8) + owner answers of 2026-11-03 (§0). Base `origin/main` f0fbe09a. ClickUp z8tj1hu4d0. Depends on CV2-16c1 (the code ships
inert without it). Size M–L.
Result: a room created from a template or the configurator opens with lux-sized, switchable default spots that do not use the
placement quota; any design warns when its estimated light is low; the free plan allows 50 placements per design.

## 0. Owner decisions (2026-11-03, binding)
- Only new rooms from a template or the configurator (rect, freeform/draw); never capture rooms, never on loading an existing design.
- Default product: the **slim Ø100 surface spot** (16c1 `spot-slim-100`).
- **Count from the lux target**, not a loose band: `N = ⌈E·A / (Φ·UF·MF)⌉`, clamped to what the room geometry can hold; grid ≈1.2–1.5 m,
  ≈0.6 m from walls; dropped ceilings, beams and door swing respected; tiny rooms (≤3 m²) may get 1–3.
- Spots on by default; >6 lights through the CV2-16a merge; no ambient-light increase.
- **User switch**: default spots can be switched off (stay placed and in the cost, emit nothing); state saved in the design. Users may
  move or delete them freely. `VITE_DEFAULT_SPOTS` is only an internal ops guard (placement off).
- **Quota**: free plan 15 → **50** placements per design; default spots do not count (server-enforced, room-based cap); all else counts.
- **Low-light warning** (O4 supersedes the rev 4 "artificial only"): the room's CURRENT light = lamps that are on + daylight through
  the windows in the active preset (none in evening/night presets or night mode); non-blocking below 150 lx; shown in every preset from
  that value, so switching to night can make it appear; in daylight it also says what is left without the sun.
- Rooms > ≈45 m² follow the lux count up to 36 spots. Beams: empty obstacle list until a beam type exists.
- Spots count in the design cost. Listing shows dimensions + "tahmini" only (16c1).

## 1. Verified facts (f0fbe09a)
| Fact | Where |
|---|---|
| Rooms created server-side; designs start empty; editor makes the first save | `apps/api/src/rooms/rooms.service.ts:107,124,140,162,433`; `rooms/designs.service.ts:134`; `scene-schema/src/index.ts:462` |
| `RoomSourceSchema` = `CONFIGURATOR_RECT`, `CONFIGURATOR_POLYGON`, `TEMPLATE`, `CAPTURE` | `packages/scene-schema/src/index.ts:55-60` |
| Share copy keeps `source`, writes items server-side; RoomsPage "new design" opens an empty design on any room | `rooms.service.ts:469`; `sharing.service.ts:224-247`; `apps/web/src/pages/RoomsPage.tsx:91-98` |
| Web creation pages → `/editor/:id${placementSearch(place)}` | `RoomTemplatesPage.tsx:49`; `RoomConfiguratorPage.tsx:291` |
| `usePlaceProduct`: consumes `place` once after load, strips `place`/`panel`/`focus` before fetching, guards on `request`/`designId` | `apps/web/src/editor/usePlaceProduct.ts:19-46` |
| Mobile: route parses `place`/`panel`/`focus`, `returnTo` rebuilds them, WebView `key={mount}` reloads `editorUrl` | `apps/mobile/src/app/editor/[designId].tsx:28-35,110-112`; `[designId].web.tsx:23-30,60`; `editor/bridge.ts:78-84` |
| Mobile creation: `rooms/templates.tsx:31`; `rooms/configurator.tsx:73,112` | `apps/mobile/src/app/rooms/` |
| Room data: `floorPolygon`, `ceilingHeight`, `openings` `{type, wallIndex, width, offset, swing}`, `ceilingAreas`, `ceilingFrame`, `structures` (COLUMN/WALL only — **no beams**) | `scene-schema/src/index.ts:68,161,194` |
| `FixtureLight {itemId, on=true, intensity=1, colorTemp?, …}`; `resolveFixtureLights` skips `on === false` | `index.ts:322`; `scene-engine/src/lighting.ts:410-416` |
| Merge: nearest spot units within 1.5 m XZ / 0.3 m Y, every member within that of the new centroid; result cut at 6 | `lighting.ts:166-169,510-580`; `litFixtureIds` `:588` |
| Renderer ignores lumens (fixed SPOT profile) | `lighting.ts:62-69,174` |
| Store actions: `addItem`, `addBundle` (one commit), `replaceItem`, `swapFamilyMember`, `removeItem`, `setAllFixturesOn` | `apps/web/src/editor/editor.store.ts:1971-2034,2068-2183,2184-2270,2274,2512,2874` |
| `ceilingElevationAt`, `pinnedHeight`, `pinFixedItems` on load | `scene-engine/src/ceilingAreas.ts:150`; `mountRules.ts:76,106` |
| Validation blocks ceiling items over structures | `scene-engine/src/validation.ts:614-623` |
| `GET /products/batch` returns `available` (ACTIVE, not taken down, vendor APPROVED) | `apps/api/src/catalog/products.controller.ts:41-52`; `products.service.ts:298` |
| Cost: missing products → `unpriced`; a public share prices only publicly visible products, the owner's own views price every non-deleted object (rev 6 correction, §9) | `scene-engine/src/cost.ts:66-80`; `designs.service.ts:375,440` |
| Quota: `design.place` checks `scene.items.length` on save and share copy; web blocks at `items.length >= limit` | `entitlements.service.ts:99-100`; `designs.service.ts:248`; `sharing.service.ts:229`; `CatalogSheet.tsx:96-120`; `usePlaceProduct.ts:15` |
| Free limit 15 in `bootstrap/plans.ts:40`, `config/env.schema.ts:46`, `infra/.env.production.example:67`, `bootstrap.spec.ts:52`, `test/sharing.e2e.ts:488`; copy parametrised (`tr.json:255` "Tasarım başına {{n}} ürün") | listed files |
| Production plan bootstrap is **create-only** (existing rows untouched; `sync` mode updates) | `apps/api/src/bootstrap/plans.ts:147-176` |
| PLACE events per newly placed `(id, productId)` | `apps/api/src/rooms/place-events.ts:17-25`; `designs.service.ts:262-286` |
| Web depends on scene-engine/scene-schema, **not** catalog-manifest; API depends on all three | `apps/web/package.json:17-18`; `apps/api/package.json:35-38` |

## 2. Design
### 2.1 Shared pure functions — `packages/scene-engine/src/defaultSpots.ts`
Constants: `DEFAULT_SPOT_PRODUCT_ID` (literal, §2.3), `DEFAULT_SPOT_DIMS {0.1, 0.1, 0.035}`, `DEFAULT_SPOT_LUMEN 1000`, `LUX_TARGET 200`,
`UF 0.5`, `MF 0.8`, `LOW_LIGHT_LUX 150`, `wallMargin 0.6` (fallback 0.4), `pitchMin 1.2`, `pitchMax 1.5`, `pitchMaxUnmerged 2.0`,
`DEFAULT_SPOT_HARD_MAX 36`, clearances (ceiling edge 0.15, structure 0.05, door 0.1, shift 0.3).

`defaultSpotLayout(room)` → `{points: [x, z][], target, luxEstimate, allLit}`:
1. `A = polygonArea(floorPolygon)`; `N = clamp(⌈LUX_TARGET·A / (lumen·UF·MF)⌉, 1, HARD_MAX)` = ⌈A/2⌉ (one spot per 2 m², ≈1.41 m pitch).
2. Frame: rotate so the longest wall lies on +X; inset region `offsetPolygon(floor, −0.6)`.
3. Candidates: every grid `(nx, nz)` centred in the inset bbox, per-axis pitch in [1.2, 1.5] (`n = 1` when the extent < 1.2); a pitch up
   to 2.0 only when the in-polygon count ≤ 6 (no merge needed). Points outside the inset polygon (L-shapes) dropped; obstacles (step 4).
   If no candidate reaches N with margin 0.6, retry with 0.4.
4. Obstacles per point (footprint radius 0.05): no footprint across a `ceilingAreas`/`ceilingFrame` edge (+0.15; inside a dropped area
   is fine), none over a structure (+0.05, the `STRUCTURE_COLLISION` test), none in a DOOR swing sector (radius leaf width + 0.1, side from
   `swing`); beams: optional `ceilingObstacles` input, empty today (owner O2: a future beam type adds its footprints here). Blocked → shift ±0.1/0.2/0.3 along its row, else drop.
5. Select: run the CV2-16a merge on each candidate (`resolveFixtureLights` with synthetic SPOT fixtures, desktop budget) → `allLit`.
   Smallest count ≥ N among all-lit candidates; if none, smallest count ≥ N (≤ 36) with `allLit: false` (owner O1); if geometry
   cannot reach N, the largest count. Ties: smaller max pitch, then fewer columns. Deterministic, row-major order.
6. `luxEstimate = count·lumen·UF·MF / A`.

`defaultSpotCap(room) = clamp(⌈A⌉ + 4, 1, 36)` from the floor area alone (rev 6, review: O(1) on every save; a property test proves it ≥ `defaultSpotLayout(room).points.length` for rooms from 1 m to 120 m).
`countedPlacements(scene, room) = items.length − |exempt|`, exempt = the first `cap` items (scene order) with id ∈ `lighting.defaultSpotIds` ∧ productId = `DEFAULT_SPOT_PRODUCT_ID`; PLACE events skip the same set.

Worked examples (UF 0.5, MF 0.8, 1000 lm → 400 lm per spot; final numbers pinned by the test table):
| room | A m² | N | grid (pitch m) | spots | ≈lx | merge |
|---|---|---|---|---|---|---|
| 1.5×1.5 WC | 2.25 | 2 | margin 0.4 → inset 0.7: 1×1 | 1 | 178 | — |
| 2×2 | 4 | 2 | margin 0.4 → 2×1 (1.2) | 2 | 200 | — |
| 3×4 | 12 | 6 | 3×2 (1.4 / 1.8; ≤6 so 1.8 allowed) | 6 | 200 | none |
| 4×5 | 20 | 10 | 4×3 (1.27 / 1.4) | 12 | 240 | 2×2 blocks + pairs → ≤6, all lit |
| 5×6 | 30 | 15 | 5×4 (1.2 / 1.27) | 20 | 267 | blocks → 6, all lit (expected) |
| 8×8 | 64 | 32 | 6×6 (1.36) | 36 | 225 | 9 blocks → 6 lights, ≈12 spots glow only |
A greedy row merge at 1.2 m cannot form triples (a pair's centroid is 1.8 m from the third point), so all-lit needs 2×2 blocks: both
pitches ≤1.5 and ≤6 blocks. Max all-lit ≈ 24 spots, ≈45–50 m² for favourable shapes. Perf: the render always has ≤6 lights on every
tier; 36 spots = 36 small meshes (< 2k tris each).

`estimateIlluminance(room, scene, fixtures, lumenOf)` → lux: Σ over items with fixtureType ≠ NONE and `fixtureOn` of
`lumenOf(product) × (override.intensity ?? 1) × UF × MF / A`. `lumenOf`: `DEFAULT_SPOT_PRODUCT_ID` → 1000, else `FIXTURE_LUMEN_BY_TYPE`
(conservative: CHANDELIER 1500, PENDANT 800, SPOT 500, PANEL 3000, LINEAR 1500, LED_STRIP 400, FLOOR_LAMP 800, TABLE_LAMP 400,
SCONCE 400; marked in code as an internal estimate, pinned by a test, never shown in listings). Daylight is not counted. Area 0 or a
degenerate polygon → 0 lx (never NaN).

`fixtureOn(scene, item)` (in `lighting.ts`): `override.on !== false` and, for a default spot (id ∈ `defaultSpotIds` ∧ default product),
`scene.lighting.defaultSpotsOn !== false`. Used by `resolveFixtureLights` (`:410-416`), `litFixtureIds`, the emission state and the Lamps
list, so "off" removes both the light and the glow.

### 2.2 Where placement runs (client, once, single intent consumer)
- Creation pages add `newRoom=1`: web `RoomTemplatesPage.tsx:49`, `RoomConfiguratorPage.tsx:291`; mobile `rooms/templates.tsx:31`,
  `rooms/configurator.tsx:73,112` via `editorUrl({…, newRoom})`; the mobile route parses it and keeps it in `returnTo`
  (`[designId].tsx:28-35,112`, `[designId].web.tsx:23-30,60`). No other path sets it.
- `usePlaceProduct` becomes **one consumer** `useEditorIntents` (same file): after load, one `setParams` strips `newRoom`, `place`,
  `panel`, `focus` together; then in sequence (1) default spots, (2) the `place` product. Guard on the store snapshot **at consumption**
  and again after the fetch: same `designId`, `room.source ∈ {TEMPLATE, CONFIGURATOR_RECT, CONFIGURATOR_POLYGON}`, `items.length === 0`,
  design `version === 1`, no `defaultSpotIds`, editable, `import.meta.env.VITE_DEFAULT_SPOTS !== 'off'`.
- Mobile WebView remount replays the URL: saved spots make `items > 0`; unsaved → server design still empty, placing again is correct.
- No server-side placement; API room/design creation unchanged (the ~35 API-created e2e rooms are unaffected).

### 2.3 Product resolution and fallback
- Canonical id: `DEFAULT_SPOT_PRODUCT_ID` in `@keyif/catalog-manifest/object-import` (16c1 §4). Web cannot import that package, so
  `defaultSpots.ts` holds the same literal; an API unit test (API depends on both) asserts equality.
- `fetchProductsBatch([id])`; place only if `available`, `fixtureType SPOT`, `anchorType CEILING`, `asset.glbUrl`. Else nothing (no toast).
- Deactivated later (`available:false`): placed spots stay, render from the asset, show the existing "unavailable" state, are
  **still priced in the owner's own views** (server `catalogFor` and web `CostSheet` price every non-deleted object; unpriced only in a
  public share), never dropped on save, still exempt. Cross-ref for CV2-16c1 §7 (`deactivate`): existing designs keep showing the spot's
  price after a deactivation (to be noted there; not edited from this branch).

### 2.4 Store and scene
- `addDefaultSpots(product, points)`: CEILING items at `pinnedHeight(…, recess 0)`, fixture entries `{itemId, on: true, colorTemp: 3000}`,
  `lighting.defaultSpotIds`, `lighting.defaultSpotsOn = true`; **one commit** (pattern `addBundle`); autosave stores it.
- `LightingSchema`: `defaultSpotIds?: z.array(z.string().min(1)).max(64)`, `defaultSpotsOn?: z.boolean()` (absent = on). Dangling ids
  tolerated. Older clients strip both keys (harmless: spots become ordinary, counted items).
- Pruning: `removeItem` (`:2512`) and every removal path, `replaceItem` (`:2184-2270`), `swapFamilyMember` (`:2274`) drop the id.
  Remove-default, the switch and all exemptions apply only to id ∈ list **and** productId = default.
- **User switch "Varsayılan spotlar"** (on/off) in the Lighting sheet's Lamps section next to the master switch (`StyleSheets.tsx:1305-1328`;
  same UI on mobile via the WebView), shown while a default spot exists; one commit; `setAllFixturesOn` leaves it alone (so
  `defaultSpotsOn:false` + "all lamps on" keeps them off). Switched-off default spots **stay priced** in the cost (they are placed
  products); the switch only stops light and glow.
- Shortcut **"Varsayılan spotları kaldır"** (same section), one commit. One-time toast: "{{n}} tavan spotu eklendi · Kaldır".

### 2.5 Quota (server-enforced) and plan limit
- `design.place` uses `countedPlacements(scene, roomDoc)` in `designs.service.ts:248` and `sharing.service.ts:229`; PLACE events skip
  exempt default spots (`place-events.ts`). Every web entry point uses the same function: `CatalogSheet.tsx:96` and `:120` (both
  `items.length` uses), `placeDecision` (`usePlaceProduct.ts:15`), the captured-replace check `editor.store.ts:798`, and the bundle path.
- The exemption does **not** re-check the room source (accepted): the cap is geometry-based and only default-product items in the list
  qualify, so a hand-built list on a capture room gains at most the same cap as a template room.
- Free plan **50**: defaults for fresh installs only — `plans.ts:40`, `env.schema.ts:46`, `.env.production.example:67`, `bootstrap.spec.ts:52`,
  `sharing.e2e.ts:488`. `PLAN_FREE_USER_PLACEMENTS` is **not read at runtime** (`AppConfigService.freeTier`, `app-config.service.ts:107-118`,
  has no callers) and the production bootstrap is create-only (`plans.ts:147-176`). **Live lever**: admin plan edit of `user_free`
  `placementQuota` = 50 (AdminPlansPage → `PATCH /admin/plans/:id`, `admin-plans.controller.ts:190`), owner go, after the backup, in the same
  deploy window as the API; verified by the entitlements GET (`placementsPerDesign.limit` 50).

### 2.6 Low-light warning (owner O4)
`estimateRoomIlluminance(room, scene, fixtures)` = `estimateIlluminance` (lamps that are on, §2.1) + `estimateDaylight(room, lighting)`.
Daylight: `E_ext × 0.1 × glazed area / floor area` (an average daylight factor of 0.1 per unit glazing-to-floor ratio, i.e. 20 % glazing →
DF 2 %; the glazed area is every WINDOW of the outer walls, width × height; doors never count; orientation and direct sun are not
modelled). `E_ext`: with the editable exterior light 10 000 lx × intensity × max(0.2, sin elevation), 0 in night (`MOON`) mode; without it
per preset `DAYLIGHT` 10 000, `COOL_WHITE` 7 000, `WARM_EVENING` 0, `DIM` 0 (pinned internal estimates). No windows, night or a
degenerate floor → 0 (never NaN). Lighting sheet: non-blocking banner when the total is `< 150`: "Aydınlatma yetersiz (≈{{lux}} lx;
önerilen en az 150 lx). Lamba ekleyin veya açın." and, while daylight contributes, "Güneş olmadan ≈{{luxNoSun}} lx."; a dot on the
Lighting tool and on the tools menu that holds it (desktop + mobile). Every preset, every design; i18n tr/en.

## 3. Changes by file
| File | Change |
|---|---|
| `packages/scene-engine/src/defaultSpots.ts` (+ test), `lighting.ts` (`fixtureOn`), `index.ts` | §2.1 |
| `packages/scene-schema/src/index.ts` (+ test) | `defaultSpotIds`, `defaultSpotsOn` |
| `apps/web/src/editor/usePlaceProduct.ts` → `useEditorIntents` (+ test), `EditorPage.tsx` | §2.2–2.3 |
| `apps/web/src/editor/editor.store.ts` (+ test), `sheets/StyleSheets.tsx`, `sheets/CatalogSheet.tsx`, `sheets/CostSheet.tsx`, `three/PlacedItemMesh.tsx`/`fixtureEmission.ts` (via `fixtureOn`), i18n | §2.4–2.6 |
| `apps/web/src/pages/RoomTemplatesPage.tsx`, `RoomConfiguratorPage.tsx`; web env docs (`VITE_DEFAULT_SPOTS`) | intent, ops guard |
| `apps/mobile/src/editor/bridge.ts`, `app/editor/[designId].tsx`, `[designId].web.tsx`, `app/rooms/templates.tsx`, `configurator.tsx` (+ tests) | `newRoom` |
| `apps/api/src/rooms/designs.service.ts`, `sharing/sharing.service.ts`, `rooms/place-events.ts` (+ specs) | exemption, PLACE skip |
| `apps/api/src/bootstrap/plans.ts`, `config/env.schema.ts`, `bootstrap.spec.ts`, `test/sharing.e2e.ts`, `infra/.env.production.example` | limit 50 |
| `apps/web/e2e/default-spots.spec.ts`, `e2e/fixtures/default-spot.sql` | §4.4 |

## 4. Tests
1. **Engine**: §2.1 table pinned (counts, pitches, lux); L-shape (inside, ≥0.6 m from walls); rotated room; dropped-area edge; column
   shift/drop; door sector both swings; tiny rooms 1–3; determinism; every layout passes `validateScene` without BLOCK;
   `resolveFixtureLights` lights **every** spot for every layout with `allLit` (all fixtures ≤ ≈45 m², L-shape included), exactly 6 lights
   for the > 45 m² fixtures; `countedPlacements` (listed ∧ default product only, ≤ cap, dangling ids, extras counted);
   `estimateIlluminance` (off lamp 0, `defaultSpotsOn false` 0, intensity, unknown type default, area 0 / degenerate → 0);
   `FIXTURE_LUMEN_BY_TYPE` pinned; `fixtureOn`; time bound: `defaultSpotLayout` incl. the merge simulation < 50 ms (median of 5) for
   8×8 and 12×12 rooms.
2. **Web/mobile unit**: intent consumer refuses capture and other sources, items > 0, version > 1, existing `defaultSpotIds`, unavailable
   product, fetch error, `VITE_DEFAULT_SPOTS=off`; params stripped in one call; `newRoom` + `place` → spots then product; pruning on
   remove/replace/swap; switch and shortcut; `defaultSpotsOn:false` + `setAllFixturesOn(true)` stays off; off spots still priced;
   one test walking every quota entry point (catalogue add, place intent, captured replace, bundle) with N default spots + limit − 1
   others; mobile `editorUrl`/route/`returnTo` carry `newRoom`; remount replay.
3. **API**: free plan saves N default spots + 50 others, one more fails; wrong product id or above cap → counted; share copy same rule;
   PLACE events skip default spots; `DEFAULT_SPOT_PRODUCT_ID` equals the importer id; limit 50 in `bootstrap.spec`, entitlements
   response and `sharing.e2e` details; **old-client save** (new keys stripped → spots counted): 36 spots + 15 others on limit 50 →
   `QUOTA_EXCEEDED` (pins §5).
4. **Playwright** (desktop + mobile, web 5274 → API 3101, `keyif_catalog_e2e` + `fixtures/default-spot.sql`, Redis 6): template → N
   spots, Lamps rows, cost N × price, no warning; reload → still N; switch off → no light/glow, warning, cost unchanged; on → warning gone;
   delete all spots → warning "Yapay aydınlatma yetersiz" in both `DAYLIGHT` and `DIM` presets; undo → gone; shortcut; quick rect and freeform; `newRoom` + `place`; capture room with `?newRoom=1` → 0;
   RoomsPage new design → 0; product INACTIVE → 0, no error UI; plan copy shows 50 on web Plans page and catalogue; mobile account copy
   test shows 50.

## 5. Rollout and rollback
- After the 16c1 wave is accepted (16c1 §7 rollback window). One PR; API (exemption, limit) before web; mobile native build for
  `newRoom` (until then mobile-created rooms get no spots). Live limit change per §2.5.
- Ops guard: rebuild web with `VITE_DEFAULT_SPOTS=off` (placement off; existing spots untouched). Product kill switch: 16c1 `deactivate`.
  Cap (rev 6): the room-based cap `clamp(⌈A⌉ + 4, 1, 36)` is above every layout, and the slack keeps a small room edit (area shrinking)
  from making already placed spots count; a large shrink can still move listed spots above the cap, which then count (and may hit
  the limit on the next save) until removed.
  Code rollback: revert **API and web together**. An old client or API strips `defaultSpotIds`/`defaultSpotsOn`, so default spots count
  again; a design can then exceed the limit (36 + 15 = 51 > 50) and its next save gets `QUOTA_EXCEEDED` until spots are removed (API test
  §4.3; documented in the validation doc and runbook).
- Validation evidence: perf overlay (`?perf=1`) of an 8×8 room with 36 spots, mobile viewport, evening preset (fps, draw calls, 6 lights)
  in `CV2-16c2-validation.md`.

## 6. Open questions for the owner
None (answered 2026-11-03, review log O1–O3).

## 7. Out of scope
Per-product lumen in the renderer; recessed spots (04g); server-side placement.

## 8. Review log
| # | Source | Finding | Resolution |
|---|---|---|---|
| 4 | Architect (B) | Pitch ≤1.5 on the pairing axis, merge-compatible, tiny rooms, re-derived examples, all-lit test | §2.1 steps 3/5, table, §4.1. Partial disagreement: rooms > ≈45 m² cannot be all-lit within 6 lights, so they are tested for 6 lights; owner O1 |
| 5 | Architect (B) | Intent race with `?place=` | §2.2 single consumer, one strip, snapshot guard; quota reservation dropped (spots are exempt now) |
| 6 | Architect (B) | `defaultSpotIds` semantics and pruning | §2.4, §2.5 |
| 7 | Architect (B) | Mobile route, returnTo, remount | §2.2, §4.2 |
| 8 | Architect (B) | Source allow-list | §2.2 (enum verified `index.ts:55-60`) |
| 9 | Architect (B) | Feature kill switch | owner: build flag = ops guard only; user switch §2.4 |
| 11 | Architect | Id in `object-import` | canonical there; literal mirror + API equality test (web lacks the dependency) |
| 12–14 | Architect | UF/lumen/colorTemp, tests, deactivated spots | §2.1 (UF 0.5, 1000 lm), §2.4, §4, §2.3 |
| — | Owner | Slim Ø100 default; lux-derived count; limit 50; exempt spots with server cap; tiny rooms 1–3 | §0, §2.1, §2.5 |
| — | Owner | User on/off switch; low-light warning at 150 lx; photometrics internal | §2.4, §2.6; 16c1 §2 |
| R1 | Re-review | Both disagreements accepted | — |
| R2 | Re-review | Env not read at runtime; live lever = admin plan edit | §2.5 (verified `app-config.service.ts:107-118` no callers; `plans.ts:147-176`) |
| R3 | Re-review | All quota entry points | §2.5, §4.2 (`CatalogSheet.tsx:96,120`, `editor.store.ts:798`) |
| R4 | Re-review | Source allow-list in `countedPlacements`; time bound | accepted without allow-list (§2.5); benchmark §4.1 |
| R5 | Re-review | Rollback note wrong (51 > 50) | §5 revert together + API test §4.3 |
| R6 | Re-review | Off spots priced; master switch | §2.4, §4.2 |
| R7 | Re-review | Lumen table estimate; 0 lx; evening-only warning | §2.1, §4.1; warning presets decided by owner O3 (§2.6) |
| R8 | Re-review | Perf evidence | §5 |
| O1 | Owner 2026-11-03 | Rooms > ≈45 m² | follow the lux count up to 36 spots (6 merged lights, the rest glow); §0, §2.1 step 5 |
| O2 | Owner 2026-11-03 | Beams | empty obstacle list until a beam type exists; a future beam type adds obstacles to the layout; §2.1 step 4 |
| O3 | Owner 2026-11-03 | Low-light warning presets | all presets incl. daytime; artificial light only; copy "Yapay aydınlatma yetersiz (≈X lx)"; §2.6 (superseded by O4) |
| O4 | Owner 2026-11-03 (during implementation) | The warning should judge the room's current light | daylight through windows per active preset + lamps; night presets/mode have no daylight; copy "Aydınlatma yetersiz (≈X lx …)" + "Güneş olmadan ≈Y lx" by day; §0, §2.6, tests §4.1/§4.4 |
| O5 | Owner 2026-11-03 (16c1 size families) | Bigger spots should look brighter; the estimate should follow dimming and the real lumen of the size | §11: render intensity × clamp(lumen / 1000, 0.4, 3) for the 9 mapped spot sizes, unknown products unchanged; estimate uses the same lumen map × the lamp's dimmer, off = 0 |

## 9. Implementation notes (rev 5, branch feat/cv2-16c2-default-spots)
- **Grid selection across margins.** The 0.6 m and 0.4 m grids of a tier are candidates together: the smallest all-lit count ≥ N wins
  (ties: 0.6 m first, smaller max pitch, fewer columns); without an all-lit grid the 0.6 m one is kept when it reaches N. Reason: the 5×6
  example's 0.6 m grid (1.2/1.27, 20 spots) is not all lit after the greedy merge, its 0.4 m grid (1.3/1.4, 20 spots) is. Pinned table:
  1.5×1.5 → 1, 2×2 → 2, 3×4 → 6 (1.8/1.4), 4×5 → 12 (1.4/1.27), 5×6 → 20 (1.4/1.3, all lit), 8×8 → 36 (1.36, not all lit). A 6×7 room
  (42 m²) gets 25 spots, not all lit (more than 24 cannot be all lit, as §2.1 says).
- **Rooms past ≈80 m².** No grid inside the 1.5 m band reaches N within 36 spots there, so a second tier widens the pitch (≥ 1.2 m) to
  spread 36 spots evenly (12×12 → 6×6 at 2.16 m, ≈100 lx, so the warning shows): O1's "follow the lux count up to 36".
- **Deterministic merge.** Default spot ids share one random prefix plus a zero-padded index (`defaultSpotItemId`), so the CV2-16a merge's
  id tie-break orders them as the layout simulation did: `allLit` holds for the placed spots (tested with several prefixes).
- **Door sectors** use the room's outer-wall doors (inward swings); interior-wall doors are not obstacles.
- **Deactivated spots stay priced in the owner's own views.** §1/§2.3 assumed the server prices only public rows; for objects it prices
  every non-deleted row (`catalogFor`), web `CostSheet` matches it. Unpriced only in a public share (published products only). Not changed.
- **Quota display.** The catalogue's "x / 50 ürün" shows counted placements. The bundle path keeps its existing gate (one free slot), now
  on the counted value; the server still checks the whole save.
- **Ops guard.** `VITE_DEFAULT_SPOTS` is a build ARG of `infra/docker/web.Dockerfile` (compose tunnel args, env examples).
- **Free plan 50** also in `.env.example` and the CI env (`.github/workflows/ci.yml`), otherwise `sharing.e2e` (51 > 50) fails in CI.
- **Canonical id test.** `DEFAULT_SPOT_PRODUCT_ID` = `9b0a658e-f766-579a-9ce0-09fc8bfebf02` (uuid5 in the seed namespace, node:crypto and
  Python `uuid` agree); the API spec derives it again and holds a skipped import test of `@keyif/catalog-manifest/object-import` to
  enable after 16c1 merges.
- **Runner.** `apps/api/test/run-default-spots.cjs`: scratch DBs `keyif_cv216_scratch_<hex>` only, API 3101 / web 5274 / Redis 6,
  API e2e, `sharing.e2e` on a CI-like scratch, Playwright desktop + mobile, then the INACTIVE phase.
- **Not done here:** the §5 perf evidence (`?perf=1`, 8×8 with 36 spots on a phone viewport) and `CV2-16c2-validation.md` (needs the
  16c1 asset and a manual run).

## 10. Review fixes (rev 6, 2026-11-03: code + security request changes, UX approve)
| # | Finding | Resolution |
|---|---|---|
| C1 | CPU DoS: the layout-based cap ran on every save and share accept (≈ extent⁴) | Server cap is the closed form `clamp(⌈A⌉ + 4, 1, 36)`; `countedPlacements` never calls the layout. Property test (rects, thin, L, rotated, door/drop/column, 1–120 m) |
| C2 | Client layout unbounded | Rows ≤ 36 per axis, the band tier starts at ⌈extent/2.0⌉ + 1 rows, grids over 36 points skipped before building, ≤ 8 merge simulations per tier. 200 m, 1 km and 0.8 m × 1 km rooms < 50 ms (test). Large irregular rooms whose full grid exceeds 36 points but whose in-room part would not are no longer candidates |
| C3 | "All lamps" vs the default switch | `setAllFixturesOn` skips default spots held off by the switch; switching them on clears their own off (one commit) |
| C4 | PLACE skip vs cap | `exemptDefaultSpotIds`: the first `cap` listed spots, shared by the quota and the PLACE skip |
| C5 | Id length | `defaultSpotIds` items ≤ 64 characters |
| C6 | Door sector walls | `wallsOf(room.floorPolygon)` as `resolveFixtureLights` |
| U1 | Banner live region | `role="note"`; a visually hidden status line announces only appear/clear |
| U2 | Dot | `warning-600` token; the tools trigger is described by "Aydınlatma yetersiz" while low (its name stays "Özelleştir"); shown for all designs (owner decision pending) |
| U3 | Notice | "Kaldır" has a 44 px hit area; the notice hides once no default spot is left (remove or undo) |
| U4 | Held-off lamp switches | `aria-disabled` + a visible hint "Varsayılan spotlar kapalı; önce onları açın." |
| U5 | Intents | the account is needed only for the `place` step |
| U6 | Recompute on drag | one memoised selector keyed on lighting, item id/product signature, floor polygon, openings, products |
| U7 | Copy | values before advice; EN "Without daylight ≈X lx." |
- **WebView remount before the first save** replays `newRoom=1`: the server design is still empty (version 1), so the spots are
  placed again on the fresh page, which is correct (the previous page's unsaved spots are gone); after a save nothing happens.

## 11. Lumen-scaled brightness and dimming (rev 7, owner O5)
CV2-16c1 rev 5 ships SIZE families: slim Ø80/100/120/150/200 = 700/1000/1400/2000/3000 lm, cylinder Ø60/75/90/110 =
400/600/800/1200 lm; product id `uuid5("object:renoda-blender:<assetId>:product")` in the seed namespace. The canonical map is
`OBJECT_LUMEN_BY_ASSET` in `@keyif/catalog-manifest/object-import` (wt-16c1).
- **Mirror.** `SPOT_LUMEN_BY_PRODUCT_ID` (scene-engine, literal, keyed by product id; the web cannot import the manifest). API test:
  every canonical asset maps through the uuid5 id to the same lumen (`.skip` + TODO until 16c1 merges; the ids are re-derived now).
- **Render (a).** `resolveFixtureLights`: a light's intensity = today's value × `lumenScale(productId, type)`, where `lumenScale` =
  `clamp(lumen / RENDER_REFERENCE_LUMEN[type], 0.4, 3)` for a mapped product (SPOT reference 1000 lm, the default Ø100 → ×1) and exactly 1
  for every unmapped product. So Ø200 = ×3, Ø80 = ×0.7, cylinder Ø60 = ×0.4. The CV2-16a merge keeps its rule (mean of the members'
  scaled intensities × √n), the 6-light cap and the light order are unchanged (order never depends on intensity); the body glow is
  unchanged (a type/category property clamped to 1; a size does not glow differently). No light, shadow or draw call is added, so touch
  cost is unchanged.
- **Estimate (b).** `defaultLumenOf`: mapped product → its lumen (Ø200 swap = 3000 lm), else the type table. `estimateIlluminance`
  multiplies each lamp by its own dimmer (`lighting.fixtures[].intensity`, 0–3) and counts nothing for a lamp that is off (`fixtureOn`).
  The Lighting panel has no global lamp dimmer (the only global intensity is the exterior sun, which feeds daylight, §2.6).
- Tests: engine (scale per size, clamp, unknown = exact old intensity, merged cluster, estimate with dimmer/swap/off); Playwright: the
  floor under a Ø200 is brighter than under a Ø100 at night; dimming every lamp makes the warning appear.
