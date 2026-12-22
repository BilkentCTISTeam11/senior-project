# S7-04 — Bake Invalidation & Undo-to-Cached-Bake (Işık-4)

Status: done (implemented, independently reviewed, fixed, and verified 2026-12-08)

Source: `~/projects/handoffs/07-bake/HANDOFF.md` (order step 3, Işık-4); ClickUp "Işık-4" https://app.clickup.com/t/z8tj1j71zj (parent https://app.clickup.com/t/z8tj1j71zb).
Prerequisites: S7-02 (`53f43ca0e`), S7-03 (`fc9995ff1`) on `feature/s7-bake`.

## 1. Goal & Scope

When a user edits a design that already has a baked lightmap (moves/adds/removes an item, changes a material, edits room geometry, or changes fixture/exterior lighting settings), the editor must:
1. Immediately fall back to Işık-1 display lighting (`activeBake = null`) and show a non-blocking banner: **"Işık güncel değil · Yeniden pişir"** (EN: *"Lighting is out of date · Re-bake"*).
2. If the user undoes (or reverts) back to a previously baked scene state whose signature is known in either the local session cache (live WebP `Blob` / `ObjectURL`s) or the design's server-backed bakes (`GET /designs/:id/bakes` / R2), automatically restore that cached bake and dismiss the stale banner without re-baking.
3. In v1, clicking **"Yeniden pişir"** re-bakes the full scene (day + night) and uploads the new `(designId, sceneSignature)` via the existing `POST /designs/:id/bakes` endpoint.

Out of scope for Işık-4:
- Applying baked lightmap textures onto live WebGL materials in web/mobile walkthroughs (Işık-5).
- Incremental / partial lightmap re-baking (v1 always re-bakes the full scene).

## 2. Canonical Scene Signature (`@keyif/scene-engine`)

Move canonical payload construction from `apps/web/src/editor/bake/bake.api.ts` into a shared pure module `packages/scene-engine/src/bakeSignature.ts` (exported from `@keyif/scene-engine`) so web (Işık-4) and mobile (Işık-5) compute byte-identical SHA-256 signatures.

### 2.1 Denylist-based canonicalization (`v: 2`, Architect A1)
Instead of cherry-picking a fragile allowlist of subfields, `canonicalBakePayload(room, scene)` canonicalizes the **entire** `RoomDocument` and `SceneDocument` with recursive key sorting, 4-decimal float quantization (`Math.round(n * 1e4) / 1e4`, normalizing `-0` to `0`), deterministic sorting of keyed collections (`items` by `id`, `walls` by `wallIndex`, `structureFinishes` by `structureId`, `openings` by `id`/`openingId`, `structures` by `id`, `raisedAreas` by `id`, `ceilingAreas` by `id`, `capturedObjects` by `id`, `capturedEdits` by `id`, `curtainRails` by `id`, `kitchenRuns` by `id`, `compositions` by `id`, `designZones` by `id`, `lighting.fixtures` by `itemId`, `lighting.defaultSpotIds` lexically), and **explicitly strips ONLY non-lighting fields**:
- **Excluded from `scene`**:
  - `cameras` (saved viewpoints do not change lightmaps)
  - `lighting.preset` and `lighting.exterior.mode` (`SUN`/`MOON`) — a single bake already contains both Day (`SUN`) and Night (`MOON`) sets, so toggling Day/Night viewing mode never invalidates the bake
  - `lighting.fixtureItemId` (legacy live shadow priority, unused in bake)
  - `items[].origin` (`MANUAL` / `AI` / `MATCH` provenance metadata)
  - `roomId`, `schemaVersion` (structural envelope)
- **Automatically included (complete schema coverage)**:
  - All `RoomDocument` geometry & appearance: `floorPolygon`, `ceilingHeight`, `ceilingFrame`, `openings`, `structures`, `structureOpenings`, `raisedAreas`, `ceilingAreas`, `capturedObjects`, `surfaceColors`, `walls` (incl. `thickness` & `id`).
  - All `SceneDocument` items, materials & lighting: `items` (incl. `id`, `productId`, `variantId`, `assetVersion`, `anchor`, `position`, `rotationY`, `params`, `config`, `wallIndex`, `parentItemId`, `runId`, `runOffset`, `slot`, `compositionId`, `host`, `shelf`), `floor`, `defaultWall`, `ceiling`, `walls`, `structureFinishes`, `baseboard`, `openings`, `capturedEdits`, `curtainRails` (incl. per-layer `open`), `kitchenRuns`, `compositions`, `designZones`, `lighting.exterior` (`azimuth`, `elevation`, `intensity`, `colorTemp`), `lighting.defaultSpotsOn`, `lighting.defaultSpotIds`, `lighting.builtInLedOn`, `lighting.capturedLightsOn`, `lighting.fixtures` (`itemId`, `on`, `intensity`, `colorTemp`, `angle`, `beam`, `optic`, `recess`, `profileId`).

### 2.2 Hashing
- `packages/scene-engine` exports `canonicalBakePayload(room, scene): string` and `BAKE_SIGNATURE_VERSION = 2`.
- `apps/web/src/editor/bake/bake.api.ts` delegates `computeSceneBakeSignature(room, scene)` to `canonicalBakePayload(room, scene)` + WebCrypto `crypto.subtle.digest('SHA-256', ...)`.

## 3. Two-Tier Bake Cache & State Machine (`apps/web/src/editor/bake/bake.store.ts`)

### 3.1 Live-Blob Local Session Cache + Server `bakes[]` (Architect A2)
- `bakes: DesignBakeRecord[]`: server-backed bakes from `GET /designs/:id/bakes` and `POST /designs/:id/bakes` (valid R2 URLs, bounded by `limits.maxPerDesign`).
- `localCache: LocalBakeEntry[]`: in-memory LRU per design session, capped at `MAX_LOCAL_BAKES = 4`, storing `{ record: DesignBakeRecord, objectUrls: string[] }` where `record`'s `dayShellUrl`/`nightShellUrl`/`dayItemsUrl`/`nightItemsUrl` are live `URL.createObjectURL(blob)` URLs created from the session's encoded WebP `Blob`s (returned alongside `bake` by `runClientBake`).
  - **No dead R2 URLs**: if the server's FIFO eviction deletes an older bake from Postgres + R2 (`maxPerDesign = 2` on free plan), `localCache` still serves valid in-memory WebP `ObjectURL`s for undo within the session!
  - **Strict memory cleanup**: `URL.revokeObjectURL()` is called for every `objectUrl` whenever an entry is evicted from `localCache` or when `reset()` runs on design switch / unmount.
- `currentSignature: string | null`: latest computed SHA-256 of `(room, scene)`, written **solely** by `useBakeInvalidation`.
- `activeBake: DesignBakeRecord | null`: resolved synchronously via `resolveActiveBake(sig, bakes, localCache)` — prefers `bakes[]` (fresh server R2 record), falls back to `localCache` (live session `ObjectURL` record), else `null`.
- **Hydration ordering safety (Architect A4)**: `hydrate(bakes, limits)` AND `finish(bake, nightDarkNotice, localBlobs)` AND `setCurrentSignature(sig)` all synchronously recompute `activeBake = resolveActiveBake(get().currentSignature, ...)`. `finish()` never overwrites `currentSignature`.
- Derived freshness helper `bakeFreshnessOf(state)`:
  - `'none'` when `bakes.length === 0 && localCache.length === 0`
  - `'fresh'` when `activeBake !== null`
  - `'stale'` when `(bakes.length > 0 || localCache.length > 0) && activeBake === null && currentSignature !== null`

### 3.2 Imperative Signature Watcher (`apps/web/src/editor/bake/useBakeInvalidation.ts`, Architect A4)
Mounted in `EditorPage.tsx` without subscribing React state to per-frame drags:
- Uses `useEditorStore.subscribe(...)` imperatively (zero `EditorPage` re-renders during drags, preserving `useFrozenDuringRunDrag`).
- Computes initial signature when `loaded && room && scene`.
- On subsequent `(room, scene)` reference changes:
  - If `state.dragging || Boolean(state.runDrag)`: debounces `150 ms`.
  - Otherwise (committed edit, undo, redo): runs immediately (`0 ms`).
- Monotonic `seq` guard prevents an older async SHA-256 resolution from overwriting a newer signature.

### 3.3 Mid-Bake Snapshot Isolation (`apps/web/src/editor/bake/bakeSession.ts`, Architect A3)
- At the very start of `runClientBake`, synchronously compute `startSignature = computeSceneBakeSignature(room, scene)` and build `dayBuilt` + `nightBuilt` light rigs from the initial `liveScene` **before** long GPU tracing begins (holding `nightLights` + `nightBackground` from that start snapshot so the night pass never reads a post-edit `liveScene`).
- Return `{ bake, nightDarkNotice, blobs: { dayShell, nightShell, dayItems, nightItems } }` so `finish()` can populate `localCache` with live `ObjectURL`s.

## 4. UI & Trigger Extraction

### 4.1 Shared trigger & capability helper (`apps/web/src/editor/bake/startClientBake.ts`)
- Deduplicate `detectClientBakeCapability()` (currently duplicated in `BakeSection.tsx` and `bakeSession.ts`) into `startClientBake.ts`.
- Export `triggerClientBake(t, maxResolution)` used by both `BakeSection` and `BakeStaleBanner`.

### 4.2 Stale Banner (`apps/web/src/editor/bake/BakeStaleBanner.tsx`, Architect A4)
Mounted in `EditorShell.tsx` in the top-center floating slot:
- Visible ONLY when `!presenting && !readOnly && !walking && !modularOpen && aiPhase === 'idle' && bakeFreshness === 'stale'` and no bake is currently running (`preparing | baking-day | baking-night | uploading`).
- Copy:
  - TR: `Işık güncel değil` · button `Yeniden pişir`
  - EN: `Lighting is out of date` · button `Re-bake`
- `data-testid="bake-stale-banner"` and `data-testid="bake-rebake-btn"`.
- Clicking **"Yeniden pişir"**: checks `detectClientBakeCapability()`; if `ok`, calls `triggerClientBake(...)` directly; otherwise opens `useEditorStore.getState().openSheet('lighting')`.

### 4.3 `BakeSection.tsx` freshness indicator
- Shows `"Pişirilmiş ışık güncel"` (`data-testid="bake-fresh-badge"`) when `fresh`, and `"Yeniden pişir"` button label when `stale`.

## 5. Verification Plan

1. **Unit tests (`packages/scene-engine/src/bakeSignature.test.ts`)**:
   - Determinism across item/wall/fixture ordering and float `-0` / precision noise.
   - Coverage of `ceilingFrame`, `structureOpenings`, `capturedObjects`, `walls[].thickness`, `capturedEdits`, `curtainRails[].layers[].open`, `kitchenRuns`, `compositions`, `items[].config`, `fixtures[].beam`/`optic`/`recess`/`angle`, `capturedLightsOn`.
   - Confirmed ignored fields: `lighting.preset`, `lighting.exterior.mode`, `cameras`, `lighting.fixtureItemId`, `items[].origin`.
2. **Unit tests (`apps/web/src/editor/bake/bakeInvalidation.test.ts`)**:
   - Both hydration orderings (`setCurrentSignature` → `hydrate` and `hydrate` → `setCurrentSignature`) converge to `fresh`.
   - Move/edit → `stale` → undo → `activeBake` restored from `bakes[]`.
   - FIFO eviction (A → B → C under `maxPerDesign = 2`) → undo to A restores from `localCache` with live `ObjectURL`s; evicting/resetting calls `URL.revokeObjectURL`.
   - Mid-bake edit does not overwrite `currentSignature` or mark the old-signature bake `fresh`; `bakeSession` night pass uses start snapshot even if `liveScene` mutates mid-bake.
3. **Playwright e2e (`apps/web/e2e/light-invalidation.spec.ts` + `playwright.light-invalidation.config.ts`, port `5357`, `--workers=1`)**:
   - Open editor with a pre-baked design matching initial signature → no stale banner.
   - Edit scene (e.g. toggle lamp / change floor material) → `bake-stale-banner` appears (`"Işık güncel değil"` + `"Yeniden pişir"`).
   - Undo (`Ctrl+Z` / Undo button) → `bake-stale-banner` disappears and cached bake returns.
   - Clicking `bake-rebake-btn` on non-WebGPU opens the Lighting sheet.
4. **Checks**: `scene-engine` build + tests, `web` typecheck, `eslint --max-warnings 0`, Vitest (`--maxWorkers=2`), Playwright (`--workers=1`), all under `NODE_OPTIONS=--max-old-space-size=3072 flock /tmp/renoda-heavy.lock`.

## 6. Decisions for Owner

- **I1 (Day/Night viewing mode excluded)**: Toggling Day/Night (`lighting.preset` / `exterior.mode`) does not invalidate the bake since each bake holds both Day and Night sets.
- **I2 (Two-tier cache with live Blobs)**: `bakes[]` (server R2, `2` free / `5` premium) + session `localCache` (up to `4` in-memory WebP `ObjectURL` entries, revoked on eviction/design switch) so undo never hits dead 404 R2 URLs.

## 7. Validation (2026-12-08)

### Independent Reviewer Findings & Fixes
An independent `reviewer` subagent reviewed all Işık-4 changes against this spec and identified 2 blocking issues + 1 low-risk edge case, all fixed before commit:
1. **Locale-independent UTF-16 code-unit sorting** (`packages/scene-engine/src/bakeSignature.ts`): replaced `localeCompare` with deterministic code-unit comparison `(a, b) => (a < b ? -1 : a > b ? 1 : 0)` so Turkish (`tr-TR`) and English (`en-US`) runtimes produce byte-identical canonical JSON and SHA-256 signatures across web and mobile.
2. **`capturedId` support for `capturedEdits`** (`packages/scene-engine/src/bakeSignature.ts`): added `capturedId` to `stableKeyOf()` so `scene.capturedEdits` is canonically sorted.
3. **`RoomDocument.walls` positional edge order preserved** (`packages/scene-engine/src/bakeSignature.ts`): scoped `walls` sorting to entries keyed by `wallIndex` (`SceneDocument.walls`), preserving positional order for `RoomDocument.walls`.
4. **Expanded schema tests** (`packages/scene-engine/src/bakeSignature.test.ts`): added assertions for `capturedEdits`, `RoomDocument.walls` positional order, `SceneDocument.walls` ordering, `structureOpenings`, `capturedObjects`, `kitchenRuns`, `compositions`, `items[].config`, `fixtures[].optic`, and Turkish `'I'`/`'i'` code-unit ordering.

### Automated Checks (all run with `NODE_OPTIONS=--max-old-space-size=3072 flock /tmp/renoda-heavy.lock`)
- `pnpm --filter @keyif/scene-engine build` → PASS
- `pnpm --filter @keyif/scene-engine exec vitest run --maxWorkers=2 src/bakeSignature.test.ts` → **4/4 passed**
- `pnpm --filter @keyif/web typecheck` → PASS
- `pnpm exec eslint --max-warnings 0` on all 13 new/modified Işık-4 files → PASS (0 errors, 0 warnings)
- `pnpm --filter @keyif/web exec vitest run --maxWorkers=2 src/editor/bake/bakeInvalidation.test.ts src/editor/bake/bakeSession.test.ts src/editor/render/renderImports.test.ts` → **18/18 passed** (5 + 6 + 7)
- `pnpm --filter @keyif/web exec playwright test -c playwright.light-invalidation.config.ts --workers=1` → **1/1 passed** (`5.8s`: pre-baked fresh → edit → banner `"Işık güncel değil · Yeniden pişir"` → undo → cached bake returns → redo → click opens Lighting sheet)
