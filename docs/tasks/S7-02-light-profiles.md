# S7-02 — Light profile catalogue (Işık-2)

Status: done (implemented, independent review fixes folded in, verified locally)

Source: `~/projects/handoffs/07-bake/HANDOFF.md` (order step 1, Işık-2); `~/projects/handoffs/07-bake/ies/profiles.json` & `README.md`; ClickUp "Işık-2" https://app.clickup.com/t/z8tj1j71zg (parent https://app.clickup.com/t/z8tj1j71zb), related R-27 IES profiles https://app.clickup.com/t/z8tj1j61ya.
Prerequisite: S1 display lighting (Işık-1, PR #222) verified on `origin/main` (`d9d484ed6`).

## 1. Today (verified 2026-12-08)

- **Prisma (`apps/api/prisma/schema.prisma`)**: `Product` has `fixtureType: FixtureType` (`NONE`, `CHANDELIER`, `PENDANT`, `SPOT`, `LED_STRIP`, `FLOOR_LAMP`, `TABLE_LAMP`, `SCONCE`, `PANEL`, `LINEAR`). Product-specific specs follow a consistent 1:1 table pattern: `ProductSurfaceSpec`, `ProductOpeningSpec`, `ProductCurtainSpec`, `ProductParamSpec`. There is no `LightProfile` table and no `ProductLightSpec` table.
- **Scene schema (`packages/scene-schema/src/index.ts`)**: `FixtureLightSchema` holds `itemId`, `on`, `intensity`, `colorTemp`, `angle` (legacy half-angle), `beam` (CV2-20 full angle 10..150), `optic` (`OPAL | HONEYCOMB | SPREAD | OVAL | WASH`), `recess`. No `profileId`.
- **Scene engine (`packages/scene-engine/src/`)**:
  - `lightSpecs.ts`: static map `LIGHT_SPEC_BY_PRODUCT_ID` for 18 generated CV2-16c1/CV2-04g spot products (`beamDeg`, `beamOptions`, `cct`, `accepts`). Pinned to generator JSON by `apps/api/src/catalog/light-specs.spec.ts`.
  - `lighting.ts`: `FIXTURE_PROFILES` and `resolveFixtureLights` (pinned by `lighting-golden.json`).
  - `renderLights.ts`: pure physical inventory (`RenderLight`) consumed by the WebGPU path tracer (`apps/web/src/editor/render/renderLightRig.ts`). Uses `SPOT_LUMEN_BY_PRODUCT_ID` → `RENDER_LUMENS_BY_TYPE` (`LINEAR` and `LED_STRIP` are **per metre** of body length) and `DEFAULT_LAMP_CCT_K` (2700 K). No IES profile reference yet.
- **Live editor (`apps/web/src/editor/`)**:
  - S1-03b made all live fixtures visual-only (glow + instanced halos, `three/cookiePlan.ts` deleted).
  - `sheets/StyleSheets.tsx` renders per-fixture on/off, brightness, `SpotLightControls` (beam + optic chips, only for `SPOT` products in `LIGHT_SPEC_BY_PRODUCT_ID`, under `"Render ve ışık pişirmede kullanılır"`), and CCT chips (`[Preset, 2700, 4000, 5500]` for non-spots; `[Preset, 2700, 3000, 4000, 6500]` for spots with a light spec).
  - `three/BeamAngleControl.tsx` renders a beam selector in the 3D selection toolbar for `SPOT`.
  - `lightOptics.ts` holds `offeredOptics`, `displayBeam`, `washAvailable`, `beamLabelKey`, `cctLabelKey`.
- **Vendor UI (`apps/web/src/pages/vendor/VendorProductEditPage.tsx`)**: exposes `fixtureType` select when `showFixture` is true; no profile picker or IES upload.
- **IES set (`~/projects/handoffs/07-bake/ies/`)**: 24 Renoda-generated IES LM-63-2002 files (`CC0-1.0`), `profiles.json` (id, TR/EN name, filename, `symmetric`, default `lumens`, default `cct`, and `types`: 13 light types → ordered allowed profile id lists). Three.js `0.186.1` in `apps/web` includes `three/examples/jsm/loaders/IESLoader.js`.

## 2. Decisions for the owner

- **P1. Unify with existing optics (no parallel model).**
  - *Recommendation*: In the Lighting sheet, replace the spot-only beam/optic chips with a single **Light profile** chip row shown for **every** placed lighting fixture (`fixtureType !== 'NONE'`), listing only the profiles allowed for that fixture's `LightProfileType` (plus the product's own manufacturer IES chip when present), under the S1-03b `"Render ve ışık pişirmede kullanılır"` note. Also include `3000 K` in the non-spot CCT chip list (11/24 profiles default to 3000 K). In the 3D selection toolbar for `SPOT`, `BeamAngleControl` becomes a compact profile `<select>` backed by the same allowed list (including manufacturer IES when present and disabling `wallwasher` when `!washAvailable`). Legacy `FixtureLight.beam` and `FixtureLight.optic` stay in `@keyif/scene-schema` and map deterministically to an allowed `LightProfile` id when `profileId` is absent; selecting a profile writes `profileId` and clears stale `beam`/`optic`/`angle`. `LIGHT_SPEC_BY_PRODUCT_ID` and `resolveFixtureLights` remain untouched so existing scene-engine goldens stay byte-identical.
  - *Alternative*: Keep beam/optic chips alongside a second profile picker for spots (rejected: creates the parallel model the handoff explicitly warns against).

- **P2. Built-in 24 IES profiles storage & seeding.**
  - *Recommendation*: Commit the 24 generated `.ies` files + `profiles.json` (~100 KB total, CC0-1.0) under `apps/api/prisma/seed/ies/` and mirror the manifest data (ids, TR/EN names, lumens, cct, symmetric, type→allowed map) in `@keyif/scene-engine/src/lightProfiles.ts` (pinned by a unit test against `profiles.json`, same pattern as `light-specs.spec.ts`). A dedicated idempotent CLI seeder (`pnpm --filter @keyif/api seed:light-profiles --expect-database <db>`, also called by dev `seed.ts`) calls `ensureBucket`, unconditionally uploads the 24 `.ies` files (~100 KB total) to S3/R2 at `light-profiles/<id>.ies` (`text/plain; charset=utf-8`), computes SHA-256, and upserts `light_profiles` and `light_type_profiles` with licence `CC0-1.0`. Production deploy step: run `seed:light-profiles --expect-database <db>` after `prisma migrate deploy`.
  - *Alternative*: Store `.ies` text inline in Postgres (rejected: handoff specifies "files to R2 as assets, licence CC0 recorded").

- **P3. Mapping `FixtureType` (10 values) to `LightProfileType` (13 values).**
  - *Recommendation*: Keep Prisma `FixtureType` unchanged. Derive `LightProfileType` from `(fixtureType, categorySlug, recessShape, productLightSpec.lightType)` using a single pure function in `@keyif/scene-engine`:
    - `SPOT` → `track-spot` (`ray-spot`), `downlight` (`recessShape === 'CIRCLE'` or `spot-rec-*`/`spot-recd-*`), `wall-washer`, or `spot` (default, including surface-mounted `spot-slim-*`). Vendors may choose among these 4 subtypes for `SPOT` products.
    - `PENDANT` → `ceiling-flush` (`plafonyer`) or `pendant` (default). Vendors may choose between these 2 subtypes for `PENDANT` products.
    - `CHANDELIER` → `chandelier`; `PANEL` → `led-panel`; `LINEAR` → `linear`; `SCONCE` → `wall-sconce`; `FLOOR_LAMP` → `floor-lamp`; `TABLE_LAMP` → `table-lamp`; `LED_STRIP` → `led-strip`.
  - *Alternative*: Add new values to Prisma `FixtureType` enum (rejected: breaks wide enum switches across engine, API, web, mobile, and importer).

- **P4. Manufacturer custom IES upload & licence gate.**
  - *Recommendation*: Vendors (including `PENDING` vendors preparing drafts: `@VendorScoped({ access: 'draft' })`, aligned with `VendorProductsController`) may attach one manufacturer `.ies` file per lighting `OBJECT` product (`fixtureType !== 'NONE'`) via `POST /vendor/products/:id/light-ies` (`multipart/form-data`: `file`, `sourceUrl`, `licenceTerms`) and remove it via `DELETE /vendor/products/:id/light-ies`. Admins get matching routes `POST /admin/products/:id/light-ies` and `DELETE /admin/products/:id/light-ies` on `AdminProductsController` (consistent with `UpdateCurtainTypeDto`). Both `sourceUrl` (strictly `http:` or `https:` URL) and `licenceTerms` (non-empty text, max 1000 chars) are **required** and enforced at both API validation and a Postgres `CHECK` constraint.
  - *Alternative*: Vendor-only upload without admin routes.

- **P5. Scene capability for `FixtureLight.profileId`.**
  - *Recommendation*: Register `light-profiles-v1` in `SCENE_CAPABILITIES` (`packages/scene-schema/src/capabilities.ts`, gated by `LIGHT_PROFILES_ENABLED`, default on in dev/web/mobile just like `saved-cameras-v1`), wired into `requiredSceneCapabilities`, `SCENE_FEATURE_CHECKS`, and web/mobile `X-Scene-Capabilities` headers. This prevents older clients from silently stripping `profileId` on save and protects Işık-4 bake cache signatures.
  - *Alternative*: Omit capability (follow CV2-20 `beam`/`optic`), accepting that an older mobile build saving a design would drop `profileId`.

## 3. Data model & migration

New migration `apps/api/prisma/migrations/<ts>_light_profiles/migration.sql` + Prisma models:

1. **`LightProfile` (`light_profiles`)**
   - `id String @id` (slug, e.g. `'spot-24'`, max 64)
   - `nameTr String @map("name_tr")`
   - `nameEn String @map("name_en")`
   - `iesKey String @map("ies_key")` (S3/R2 object key, e.g. `light-profiles/spot-24.ies`)
   - `iesUrl String @map("ies_url")` (public asset URL)
   - `sha256 String` (64-char hex)
   - `symmetric Boolean @default(true)`
   - `lumens Int` (default lumen output; CHECK `lumens >= 10 AND lumens <= 100000`)
   - `cct Int` (default Kelvin; CHECK `cct >= 2000 AND cct <= 6500`)
   - `licence String` (e.g. `'CC0-1.0'`)
   - `sourceUrl String? @map("source_url")`
   - `sortOrder Int @default(0) @map("sort_order")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`

2. **`LightTypeProfile` (`light_type_profiles`)**
   - `lightType String @map("light_type")` (one of the 13 `LightProfileType` keys)
   - `profileId String @map("profile_id")` (FK → `light_profiles.id` ON DELETE CASCADE)
   - `sortOrder Int @default(0) @map("sort_order")` (0 = default profile for this type)
   - `@@id([lightType, profileId])`
   - `@@index([lightType, sortOrder])`

3. **`ProductLightSpec` (`product_light_specs`)** — 1:1 with `Product` (follows `ProductCurtainSpec` pattern)
   - `productId String @id @map("product_id")` (FK → `products.id` ON DELETE CASCADE)
   - `lightType String? @map("light_type")` (optional subtype override within `fixtureType`)
   - `profileId String? @map("profile_id")` (FK → `light_profiles.id` ON DELETE SET NULL)
   - `lumens Int?` (optional product lumen override; CHECK `10..100000`)
   - `cct Int?` (optional product CCT override; CHECK `2000..6500`)
   - `customIesKey String? @map("custom_ies_key")`
   - `customIesUrl String? @map("custom_ies_url")`
   - `customIesFilename String? @map("custom_ies_filename")`
   - `customIesSha256 String? @map("custom_ies_sha256")`
   - `customIesSourceUrl String? @map("custom_ies_source_url")`
   - `customIesLicenceTerms String? @map("custom_ies_licence_terms")`
   - `customIesUploadedAt DateTime? @map("custom_ies_uploaded_at")`
   - DB `CHECK` constraint `product_light_specs_custom_ies_complete`:
     `(custom_ies_url IS NULL AND custom_ies_key IS NULL AND custom_ies_sha256 IS NULL AND custom_ies_source_url IS NULL AND custom_ies_licence_terms IS NULL AND custom_ies_filename IS NULL AND custom_ies_uploaded_at IS NULL) OR (custom_ies_url IS NOT NULL AND custom_ies_key IS NOT NULL AND custom_ies_sha256 IS NOT NULL AND custom_ies_filename IS NOT NULL AND custom_ies_uploaded_at IS NOT NULL AND length(trim(coalesce(custom_ies_source_url, ''))) > 0 AND length(trim(coalesce(custom_ies_licence_terms, ''))) > 0)`
   - DB trigger on `product_light_specs` `AFTER INSERT OR UPDATE` to bump `products.content_updated_at` and `products.content_version` (same pattern as `product_curtain_specs`). Service code **never** manually bumps `content_version` on upsert; it bumps manually **only** on row `DELETE` inside the same transaction.

## 4. Shared domain contracts (`@keyif/scene-schema` & `@keyif/scene-engine`)

### 4.1 `@keyif/scene-schema`
- Add one optional, forward-compatible field to `FixtureLightSchema`:
  ```ts
  /** S7-02 (Işık-2): chosen light profile id (one of the seeded LightProfile ids; absent = product default). */
  profileId: z.string().min(1).max(64).optional().catch(undefined),
  ```
- Under P5, add `'light-profiles-v1'` to `SCENE_CAPABILITIES` and `LIGHT_PROFILES_ENABLED` to `SCENE_CAPABILITY_FLAGS`; `requiredSceneCapabilities` includes `'light-profiles-v1'` when any `scene.lighting.fixtures` entry has `profileId !== undefined`.
- No change to existing fields (`on`, `intensity`, `colorTemp`, `angle`, `beam`, `optic`, `recess`).

### 4.2 `@keyif/scene-engine`
New module `packages/scene-engine/src/lightProfiles.ts` (re-exported from `index.ts`):
- `LightProfileType` union of the 13 keys (`'spot' | 'track-spot' | 'downlight' | 'led-panel' | 'linear' | 'ceiling-flush' | 'pendant' | 'chandelier' | 'wall-sconce' | 'floor-lamp' | 'table-lamp' | 'led-strip' | 'wall-washer'`).
- `BuiltInLightProfile`: `{ id, name: { tr, en }, file, symmetric, lumens, cct }`.
- `BUILT_IN_LIGHT_PROFILES`: frozen array of the 24 profiles + `LIGHT_PROFILE_BY_ID` lookup map.
- `LIGHT_TYPE_ALLOWED_PROFILES`: frozen `Record<LightProfileType, readonly string[]>` matching `profiles.json`.
- `FIXTURE_TYPE_LIGHT_TYPES`: frozen `Record<Exclude<FixtureType, 'NONE'>, readonly LightProfileType[]>` defining which `LightProfileType`s are valid for each `FixtureType`.
- `resolveLightProfileType(input: { fixtureType: FixtureType; categorySlug?: string | null; recessShape?: string | null; productId?: string | null; explicitLightType?: string | null }): LightProfileType | null`:
  - Returns `null` when `fixtureType === 'NONE'`.
  - If `explicitLightType` is valid for `fixtureType`, uses it.
  - Else maps `SPOT` (`ray-spot` → `track-spot`, `recessShape === 'CIRCLE'` or `spot-rec-*`/`spot-recd-*` → `downlight`, else `spot`), `PENDANT` (`plafonyer` → `ceiling-flush`, else `pendant`), and 1:1 for the remaining 7 `FixtureType`s.
- `allowedLightProfileIds(lightType: LightProfileType | null): readonly string[]`.
- `profileIdFromLegacySpotLook(input: { beam?: number; angle?: number; optic?: LightOptic; lightType: LightProfileType }): string`:
  - Deterministic mapping from CV2-20 `(beam, optic)` or legacy `angle` that **always returns a member of `allowedLightProfileIds(lightType)`**. Each ideal target (`WASH` → `['wallwasher', 'spot-60', ...]`, `HONEYCOMB` → `['downlight-darklight', 'spot-24', ...]`, `OPAL` → `['downlight-lambert', 'flood-90', 'spot-60']`, `SPREAD` → `['flood-90', 'spot-60', ...]`, bare beam → nearest nominal-angle profile in `allowedLightProfileIds(lightType)`) selects the first candidate present in `allowedLightProfileIds(lightType)`, falling back to `allowedLightProfileIds(lightType)[0]`.
- `spotFallbackFromProfileId(profileId: string): { beamDeg: number; isWallWash: boolean } | null`:
  - Pure helper mapping spot/downlight/track/washer profile IDs to their nominal full beam angle (e.g. `spot-10` → 10°, `spot-24`/`track-spot-24` → 24°, `spot-60` → 60°, `flood-90` → 90°, `flood-120` → 120°, `downlight-lambert` → 100°, `downlight-batwing` → 90°, `downlight-darklight` → 60°, `wallwasher` → 60° + `isWallWash: true`). Used by `renderLights.ts` so `RenderView` spots keep accurate cone angles and wall-washer aim before Işık-3 evaluates IES textures directly.
- `resolveFixtureProfile(input: { fixtureType, categorySlug?, recessShape?, productId?, productLightSpec?, override?: FixtureLight })`:
  - Returns `{ lightType, allowedProfileIds, activeProfileId, usesCustomIes, defaultProfileId }`.
  - Precedence:
    1. Valid `override.profileId` (must be in `allowedProfileIds`; otherwise ignored).
    2. Legacy `override.beam !== undefined || override.optic !== undefined` → `profileIdFromLegacySpotLook(...)`.
    3. Product's custom manufacturer IES (`productLightSpec.customIesUrl` present) → `usesCustomIes: true`, `activeProfileId: null`.
    4. Product's vendor-picked `productLightSpec.profileId` (if in `allowedProfileIds`).
    5. First allowed profile for `lightType` (`allowedProfileIds[0]`).

### 4.3 `renderLights.ts` integration (no regressions before Işık-3)
Extend `FixtureDims` (optional `lightSpec?`, `categorySlug?`, `recessShape?`) and `RenderLight` (optional `profileId?: string`, `customIesUrl?: string`) with exact precedence:
1. **`lumens` & `estimated`**:
   - If `productLightSpec.lumens` is set → use `productLightSpec.lumens` (fixture total, **never** multiplied by `length`), `estimated: false`.
   - Else `SPOT_LUMEN_BY_PRODUCT_ID[productId]` (existing behavior, `estimated: false`).
   - Else existing `RENDER_LUMENS_BY_TYPE[fixtureType]` (preserving per-metre scaling for `LINEAR` / `LED_STRIP`, `estimated: true`).
   - Built-in profile default lumens are **not** silently substituted over `RENDER_LUMENS_BY_TYPE` for unconfigured products, keeping all existing `renderLights` tests and per-metre linear/strip scaling unchanged.
2. **`cctK`**:
   - `override.colorTemp` (user choice) > `productLightSpec.cct` (product override) > explicit `override.profileId` or `productLightSpec.profileId` default CCT > `DEFAULT_LAMP_CCT_K` (2700 K).
   - Unconfigured fixtures with no `profileId` and no `productLightSpec` keep `DEFAULT_LAMP_CCT_K` (2700 K), preserving existing `renderLights` tests.
3. **`SPOT` fallback `beamDeg` & wall-washer `aim`**:
   - When `override.profileId` is set (and `override.beam`/`override.optic` were cleared), `renderLights.ts` uses `spotFallbackFromProfileId(resolved.activeProfileId)` to set `beamDeg` and (when `isWallWash` and `washGeometry` succeeds) aim the spot toward the wall. `resolveFixtureLights` and `lighting-golden.json` remain untouched.

## 5. API design (`apps/api`)

1. **Public catalogue endpoint (`LightProfilesController`, `GET /light-profiles`)**
   - Public (no auth required), returns `{ version: 1, licence: 'CC0-1.0', profiles: LightProfileResponse[], types: Record<LightProfileType, string[]> }` ordered by `sortOrder`.
   - `Cache-Control: public, max-age=300`.

2. **Product responses (`ProductBatchResponse`, `ProductDetailResponse`, vendor product responses, AND `editorBatch` bundle members)**
   - Add `lightSpec: ProductLightSpecResponse | null` via `lightSpecOfProduct(row, fixtureType, categorySlug, recessShape)`:
     - Returns `null` when `fixtureType === 'NONE'` or no `ProductLightSpec` row exists.
     - Drops/ignores any stale `lightType` or `profileId` incompatible with the current `fixtureType`.
   - Included in `editorBatch` top-level query **and** `memberInclude` for bundle members (`apps/api/src/catalog/products.service.ts`).
   - **Never** added to `ProductCardResponse` (preserves CV2-20 owner rule 1: no light specs on catalogue list cards).
   - `ProductLightSpecResponse`: `{ lightType: string | null; profileId: string | null; lumens: number | null; cct: number | null; customIes: { url: string; filename: string; sha256: string; sourceUrl: string; licenceTerms: string; uploadedAt: string } | null }`.

3. **Vendor product create/update (`POST /vendor/products`, `PATCH /vendor/products/:id`)**
   - Optional `lightSpec?: ProductLightSpecInputDto | null` (`lightType`, `profileId`, `lumens`, `cct`).
   - Validation (`light-spec.ts`, mirroring `curtain-spec.ts`):
     - Refused (`400 LIGHT_SPEC_INVALID`) if `kind !== 'OBJECT'` or effective `fixtureType === 'NONE'`.
     - If `lightType` is set, must be in `FIXTURE_TYPE_LIGHT_TYPES[effectiveFixtureType]`.
     - If `profileId` is set, must be in `LIGHT_TYPE_ALLOWED_PROFILES[effectiveLightType]` AND exist in `light_profiles`.
   - Deterministic `PATCH` semantics:
     - `lightSpec: null`: clears `lightType`, `profileId`, `lumens`, `cct` (leaves any uploaded custom IES intact; deletes the row only if no custom IES is attached, bumping `content_version` manually on delete).
     - Changing `fixtureType` to `NONE` with `lightSpec` omitted: existing row is kept harmlessly and hidden by `lightSpecOfProduct` (matches `curtain-spec.ts`).
     - Changing `fixtureType` between two lighting types (e.g., `SPOT` → `PENDANT`): if `lightSpec` is explicitly sent and incompatible with the new `fixtureType`, return `400 LIGHT_SPEC_INVALID`; if `lightSpec` is omitted, clear incompatible `lightType`/`profileId` columns on the existing row in the same transaction (retaining `lumens`, `cct`, and custom IES).

4. **Manufacturer IES upload/delete (`VendorLightIesController` + `AdminProductsController`)**
   - Vendor routes: `POST /vendor/products/:id/light-ies` and `DELETE /vendor/products/:id/light-ies` (`@Roles(Role.VENDOR_USER)`, `@VendorScoped({ access: 'draft' })`, throttled — aligned with `VendorProductsController` so `PENDING` vendors can prepare drafts).
   - Admin routes: `POST /admin/products/:id/light-ies` and `DELETE /admin/products/:id/light-ies` on `AdminProductsController` (reusing the same shared service method).
   - Payload (`multipart/form-data`): `file` (required, ≤ 512 KB), `sourceUrl` (required, valid URL parsed via `new URL()` with `protocol === 'http:' || protocol === 'https:'`, ≤ 500 chars), `licenceTerms` (required, non-empty trimmed string, ≤ 1000 chars).
   - Requires `product.kind === 'OBJECT'` and `product.fixtureType !== 'NONE'`.
   - Pure LM-63 validator (`apps/api/src/catalog/ies-validate.ts`, aligned with three.js `0.186.1` `IESLoader.js`):
     - Rejects empty, > 512 KB, NUL bytes / invalid UTF-8.
     - Finds `TILT=` line; accepts `TILT=NONE` or `TILT=INCLUDE` (validating the 4 tilt records: `lampToLuminaireGeometry`, integer `nPairs` ∈ `[1, 180]`, `nPairs` angles, `nPairs` multipliers); **rejects** external `TILT=<filename>` (unsupported by `IESLoader`).
     - Parses the 10-number photometric header (`nLamps`, `lumensPerLamp`, `multiplier`, `nVertical`, `nHorizontal`, `photometricType`, `unitsType`, `width`, `length`, `height`) + the **3 lamp factor numbers** (`ballFactor`, `blpFactor`, `inputWatts`).
     - Verifies `nVertical` and `nHorizontal` are positive integers within sane caps (`1 <= nVertical <= 721`, `1 <= nHorizontal <= 721`) to prevent client `IESLoader` OOM/hangs.
     - Verifies the remaining numeric stream has at least `nVertical + nHorizontal + nVertical * nHorizontal` finite numbers, with vertical angles in `[0, 180]`, horizontal angles in `[0, 360]`, and candela values finite and `>= 0`.
   - Computes SHA-256, uploads to `products/${id}/ies/${uuid}.ies` (`text/plain; charset=utf-8`), upserts `product_light_specs` (trigger bumps `content_version` once), deletes previous custom IES S3 object if replaced.
   - `DELETE`: deletes S3 object (guarded by prefix `products/${id}/ies/`), clears custom IES columns (or deletes row + manual `content_version` bump in transaction when all other columns are null).

5. **Seeder (`apps/api/src/catalog/seed-light-profiles.ts` + CLI `pnpm --filter @keyif/api seed:light-profiles`)**
   - Requires `--expect-database <name>` safety guard (matching `seed:bootstrap` and `runLineSeed`).
   - Calls `ensureBucket` before uploading.
   - Reads `apps/api/prisma/seed/ies/profiles.json` and validates all 24 `.ies` files with `validateIesFile`.
   - Unconditionally uploads all 24 `.ies` files (~100 KB total) to S3/R2 at `light-profiles/<id>.ies` (`text/plain; charset=utf-8`), then upserts all 24 `light_profiles` and replaces `light_type_profiles` inside a transaction.
   - Called automatically from `apps/api/prisma/seed.ts` (development seed); run manually with `--expect-database <db>` after `prisma migrate deploy` on staging/prod.

## 6. Web editor & vendor UI (`apps/web`)

1. **Editor (`apps/web/src/editor/`)**
   - `lightProfiles.api.ts`: fetches and caches `GET /light-profiles` (gracefully falls back to `@keyif/scene-engine`'s `BUILT_IN_LIGHT_PROFILES` + `LIGHT_TYPE_ALLOWED_PROFILES` when offline/mocked in tests, with `iesUrl: null` until API responds).
   - `lightOptics.ts`: add `offeredProfilesForFixture(product, room)` returning the allowed profiles for that fixture (in `LightProfileType` order), plus a leading `{ kind: 'custom', label }` option when `product.lightSpec?.customIes` is present. Keep `washAvailable` for disabling the `wallwasher` option when a ceiling spot is too far from any wall.
   - `sheets/SpotLightControls.tsx` (expanded to `FixtureProfileControls`, replacing the spot-only chips in `StyleSheets.tsx`):
     - Rendered for **every** placed fixture (`product.fixtureType !== 'NONE'`) in `StyleSheets.tsx`, under the `"Render ve ışık pişirmede kullanılır"` note.
     - Shows TR/EN profile name chips (only the allowed list for that fixture's `LightProfileType`, plus the product's manufacturer IES chip when attached).
     - Clicking a chip calls `setFixtureLight(fixture.id, { profileId })` (or `{ profileId: null }` when clicking the product's manufacturer IES default).
     - `wallwasher` chip is disabled with the existing `editor.opticWashFar` hint when `!washAvailable(room, fixture)`.
     - Non-spot CCT chip row in `StyleSheets.tsx` adds `3000 K` (`[Preset, 2700, 3000, 4000, 5500]`).
   - `three/BeamAngleControl.tsx`: in the 3D selection toolbar for `SPOT`, renders a `<select>` of the allowed profiles for that spot (including a manufacturer IES `<option value="">` when `product.lightSpec?.customIes` is present, and disabling `<option value="wallwasher">` when `!washAvailable(room, item)`).
   - `editor.store.ts` (`setFixtureLight`): supports `profileId?: string | null`. Validates against `allowedLightProfileIds` for the item's product; writing `profileId` deletes stale `beam`, `optic`, and `angle`; `profileId: null` deletes `profileId` (returning to product default).
   - `spotStamp.ts`: widen `withSpotStamp` to accept `{ id, fixtureType, categorySlug?, recessShape?, lightSpec? }` and preserve/drop `profileId` across swaps for **all** lighting fixtures (`fixtureType !== 'NONE'`), not only `SPOT`.

2. **Vendor product form (`apps/web/src/vendor/LightProfileFields.tsx` + `VendorProductEditPage.tsx`)**
   - Shown when `showFixture && form.fixtureType !== 'NONE'`.
   - Changing `fixtureType` or `lightType` resets incompatible `lightSpec.lightType` / `profileId`; `inputFromForm` omits `lightSpec` (`undefined`, not `null`) when `fixtureType === 'NONE'`.
   - Subtype `<Select>` (only when `FIXTURE_TYPE_LIGHT_TYPES[form.fixtureType].length > 1`, i.e., `SPOT` and `PENDANT`).
   - Profile `<Select>` showing only the allowed profiles for the effective `LightProfileType` (with TR/EN label + default lumens/CCT).
   - Optional Lumens (`10..100000`) and CCT (`2000..6500 K`) numeric inputs (blank = profile default).
   - Manufacturer IES section (available once the product is saved and has an `id`, same pattern as surface texture uploads): `.ies` file input + required Source URL input + required Licence / Terms textarea + Upload & Remove buttons.

3. **i18n (`apps/web/src/i18n/locales/{tr,en}.json`)**
   - Add TR/EN keys for lighting sheet profile caption (`editor.lightProfileCaption`), manufacturer profile label (`editor.manufacturerProfile`), subtype labels, and vendor form labels/errors.

## 7. Verification plan

1. **Unit tests**:
   - `@keyif/scene-schema`: `FixtureLightSchema` parses valid `profileId`, drops invalid/empty `profileId` without rejecting scene, preserves legacy `beam`/`optic`; `requiredSceneCapabilities` checks `'light-profiles-v1'`.
   - `@keyif/scene-engine`: `lightProfiles.test.ts` pins `BUILT_IN_LIGHT_PROFILES` (24) and `LIGHT_TYPE_ALLOWED_PROFILES` (13) to `profiles.json`; tests `resolveLightProfileType`, `profileIdFromLegacySpotLook` (guaranteed membership in `allowedLightProfileIds`), `resolveFixtureProfile` precedence, and `renderLights` backward-compatibility (unchanged lumens including per-metre `LINEAR`/`LED_STRIP`, `cctK`, `beamDeg`, `estimated`) + `profileId`/`customIesUrl`/`spotFallbackFromProfileId` propagation. Existing `lighting-golden.json` unchanged.
   - `@keyif/web`: `iesLoader.test.ts` loads all 24 `.ies` files through three.js `0.186.1` `IESLoader.parse()` and asserts valid `DataTexture` (180×1 `RedFormat`) output for every file (noting for Işık-3 that three.js `IESLoader` outputs a 1D 180×1 texture without azimuth, which Işık-3 will need to handle for the 3 asymmetric profiles `wallwasher`, `linear-troffer`, `cove-strip`); updated unit tests for `lightOptics`, `SpotLightControls`/`FixtureProfileControls`, `BeamAngleControl` (including custom IES option and disabled `wallwasher`), `StyleSheets.lightingSheet`, `LightProfileFields`, `spotStamp`, and `setFixtureLight`.
   - `@keyif/api`: `ies-validate.spec.ts` (all 24 generated files + `TILT=INCLUDE` accepted; `TILT=other.dat`, truncated missing 3 lamp factors, non-integer/oversized `nVertical`/`nHorizontal`, binary, > 512 KB, non-`http(s)` `sourceUrl` rejected); `light-spec.spec.ts` (write/read, `ProductCardResponse` exclusion, `editorBatch` bundle members, `fixtureType` transitions `SPOT → PENDANT` / `SPOT → NONE`, `content_version` single bump on upsert/delete, tenant isolation, admin upload/delete, replacing custom IES deletes old S3 key); `seed-light-profiles.spec.ts` (idempotent seed into `keyif_s7` + S3 bucket `keyif-s7` with `--expect-database`).
2. **Playwright web e2e**:
   - Focused spec (`apps/web/e2e/light-profiles.spec.ts`, mocked API, `--workers=1`): verifies a room with multiple fixture types (spot, pendant, floor lamp, sconce, plus a product with manufacturer IES) shows **only** the allowed profiles per type in the Lighting sheet, allows switching within the allowed list, persists `profileId` in scene state, and keeps the live view visual-only (Işık-1 unaffected).
3. **Checks** (all wrapped in `flock /tmp/renoda-heavy.lock`, `NODE_OPTIONS=--max-old-space-size=3072`, `--maxWorkers=2`):
   - `eslint --max-warnings 0`
   - `typecheck` across touched workspaces
   - Unit tests across `scene-schema`, `scene-engine`, `api`, `web`
   - Playwright `light-profiles.spec.ts`

## 8. Not in scope (Işık-2)

- Evaluating IES textures (and 2D azimuthal support for the 3 asymmetric profiles) in the WebGPU path tracer / client lightmap baker (Işık-3).
- Scene signature / bake invalidation banner (Işık-4).
- Lightmap walkthrough rendering on web and mobile (Işık-5).
- Bulk-importing third-party manufacturer IES libraries (explicitly forbidden by `ies/README.md`).

## 9. Validation & review fixes (2026-12-08)

- **Seed verification**: `pnpm --filter @keyif/api seed:light-profiles --expect-database keyif_s7` seeded 24 profiles and 47 type mappings; `GET http://localhost:9010/keyif-s7/light-profiles/spot-24.ies` returned `200 OK` (`text/plain; charset=utf-8`, `public, max-age=31536000, immutable`).
- **Independent reviewer findings resolved**:
  - Blocking #1 (`renderLights.ts`): `useProfileSpotFallback` now requires `resolvedProfile.explicitProfileChoice && context.override.profileId === resolvedProfile.activeProfileId` so disallowed `override.profileId` values never narrow `SPOT` `beamDeg` (tested in `lightProfiles.test.ts`).
  - Blocking #2 (`recessShape` propagation): added `currentRecessShapeOf(assets)` and loaded current validated asset `recessShape` in `VendorProductsController`, `VendorLightIesController`, and `AdminProductsController` so recessed `CIRCLE` spots resolve as `downlight` consistently on read and write (tested in `light-spec.spec.ts`).
  - Blocking #3 (partial `PATCH` cleanup): `writeLightSpec` now drops incompatible inherited `lightType`/`profileId` when `fixtureType` or `lightType` changes in a partial `PATCH` (tested for both `SPOT → PENDANT` and `downlight → spot` in `light-spec.spec.ts`).
  - Non-blocking #4–#5: synced `LightProfileFields` `sourceUrl`/`licenceTerms` via `useEffect` on `customIes` changes; included `lightSpec: true` in `VendorProductsController.activate`/`deactivate`.
  - Mobile capability note: verified `apps/mobile` does not send `X-Scene-Capabilities` or save scenes (`rg` found zero references), so no mobile header update is required for Işık-2.

