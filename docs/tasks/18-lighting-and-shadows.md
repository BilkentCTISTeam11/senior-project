# 18 — Lighting & shadows: one exterior light + interior fixtures, nothing else casts

Status: done — committed as "feat(scene-schema,scene-engine,web): lighting model (task 18)"; ambient fill tuned to 1.8 after screenshots. ClickUp: "Editör: ışıklandırma ve gölge sistemi (oda içi / dış ortam)"
(`z8tj1h8wzc`): light comes from two source groups only and only they create shadows — **room
lighting** (chandelier and every item that emits light inside) and **exterior lighting** (sun, moon,
other outside lights). No other light may cast a shadow. A later task (F2) adds a per-fixture on/off +
intensity control; design the data so that is a UI-only follow-up.

Design produced by an Opus pass and reviewed; the facts below were verified against the tree — re-check
anything you rely on and say where it turned out wrong. Fix product decisions; you own the details.

## Facts (verified)

- three is **0.186.0**: physically-correct lights only — `pointLight.intensity` is candela, `decay = 2`,
  `directionalLight.intensity` is irradiance.
- `Viewport.tsx` `SceneContents` today: `ambientLight(preset.ambient)` **and** `hemisphereLight(…, ambient·0.9)`
  (≈ 1.9× ambient of fill), an always-on `directionalLight [6,9,4] castShadow` (mapSize 1024, default frustum
  → blurry), and ONE `pointLight castShadow` at `scene.lighting.fixtureItemId`. `<Canvas shadows dpr={[1,1.75]}>`.
- `LIGHTING_PRESETS` (`apps/web/src/editor/materials.ts`): DAYLIGHT, WARM_EVENING, COOL_WHITE, DIM, … with
  `ambient, sun, sunColor, fixtureColor, fixtureIntensity, background`.
- `scene.lighting = { preset, fixtureItemId }` (`packages/scene-schema/src/index.ts`); `apps/api`
  persists the **zod-parsed** scene, so unknown keys are stripped → the schema change is mandatory. No API
  code change. `packages/*/dist` is gitignored: rebuild both packages before web typecheck.
- `FixtureType` (`apps/api/prisma/schema.prisma:267`) has 8 values: `NONE CHANDELIER PENDANT SPOT LED_STRIP
  FLOOR_LAMP TABLE_LAMP SCONCE`; `EditorProduct.fixtureType` is typed `string` (engine accepts string, narrows).
  Seed lamps: `kubbe-uclu-avize` CHANDELIER/CEILING h .65, `ay-isigi-sarkit` PENDANT/CEILING h .72,
  `yel-kavisli-lambader` FLOOR_LAMP h 1.72, `minik-seramik-masa-lambasi` TABLE_LAMP/SURFACE h .46,
  `cizgi-pirinc-duvar-apligi` SCONCE/WALL h .42.
- Item origin: CEILING items `position.y = ceilingHeight − product.height` (y is the fixture's **bottom**);
  WALL items are already pushed `depth/2` into the room (sconce offsets are measured from that point).
- Walls (inner/outer/cap), floor, raised tops `receiveShadow`; **nothing in `RoomShell` casts** (ceiling too,
  task 17). Openings are overlays (shell is watertight) → real sun patches through windows are impossible;
  hole-cutting is out of scope.
- three 0.186 `WebGLShadowMap` tests `object.layers` against the view camera → layers cannot exclude a mesh
  from one light's shadow; use per-mesh `castShadow`.

## Design

**Fixed light graph, mounted once; counts never change at runtime** (three keys shader programs on the
number of point lights / shadow casters; any change recompiles every material):

1. one `hemisphereLight(preset.sunColor, '#b8a892', preset.ambient * AMBIENT_FILL)`, `AMBIENT_FILL = 0.35`
   as a **named constant** (I will tune it after looking at screenshots) — **remove the `ambientLight`**.
   Fills cannot cast shadows.
2. one `directionalLight` = exterior source (sun by day, moon for `DIM`), `castShadow`, **frustum fitted to the
   room** (below), `target` positioned via an effect (`light.target.position.set(..); updateMatrixWorld()`).
3. `INTERIOR_SLOTS = 4` `pointLight`s always mounted. Slots `0..budget.interiorShadows-1` have `castShadow`
   **fixed at mount from the device tier**; the rest are `false` forever. Unused slots: `intensity={0}`,
   parked at the room centre — never unmounted.
- An emitting fixture's **own meshes get `castShadow = false`** (no self-shadow acne, the shade doesn't blotch
  the room): `PlacedItemMesh` takes `emitsLight?: boolean` and sets it on `Model` meshes and the `Proxy` meshes.
- Ranking of who gets a shadow slot: `shadowRank` (ceiling fixtures first), then distance to the **room
  centre** (not the camera — camera ranking would pop shadows while orbiting), then `itemId` (deterministic).
  A legacy `lighting.fixtureItemId`, if it names a fixture, jumps to slot 0.
- Tier: extract `isTouchFirst()` from `apps/web/src/editor/chrome/Walkthrough.tsx:11` into
  `apps/web/src/lib/device.ts` with `deviceTier(): 'desktop' | 'touch'` and import it back (no behaviour
  change there); read once per session (`useState(deviceTier)`).
- **Shadow updates (keep it simple):** exterior light `autoUpdate` true. Interior point lights: `autoUpdate`
  true on desktop; on **touch** `autoUpdate = false` and a small effect in `Lights` sets
  `shadow.needsUpdate = true` when `scene.items` / `scene.lighting` / the room / products change (and once
  on mount so the cube targets exist). No new store fields.

`Viewport.tsx` loses all light JSX and renders `<Lights room scene products />` (new
`apps/web/src/editor/three/Lights.tsx`: `Lights` → `ExteriorLight` + `InteriorLights` → `FixtureSlot`).

## Schema (`packages/scene-schema/src/index.ts`) — additive, backward compatible

```ts
export const FixtureLightSchema = z.object({
  itemId: z.string().min(1),                       // PlacedItem.id with product.fixtureType !== 'NONE'
  on: z.boolean().default(true),
  intensity: z.number().finite().min(0).max(3).default(1),   // × the preset's fixture intensity
  colorTemp: z.number().int().min(2000).max(6500).optional(), // kelvin; absent = preset colour
});
// SceneDocumentSchema.lighting: keep { preset, fixtureItemId } and add
fixtures: z.array(FixtureLightSchema).optional(),  // NOT .default([]): old documents must round-trip byte-identical
```
`fixtureItemId` stays (never cleared) — now only a shadow-priority hint. Back-compat rule, no migration:
every placed item with `fixtureType !== 'NONE'` is **on** unless a `fixtures` entry says `on: false`; the
editor writes `fixtures` **only when the user changes something** (F2), so opening an old design never dirties
it. Export `FixtureLight` type.

**Lighting panel (`StyleSheets.tsx` `LightingTab`) — minimal:** keep the preset grid, the fixture list and the
`setFixture` action; only the meaning changes: relabel the second section "Priority shadow source" /
"Öncelikli gölge kaynağı", replace the "none" option by "Automatic" / "Otomatik" (`fixtureItemId === null`), and
show on each row a small "casts shadow" chip when `resolveFixtureLights` marks it. i18n keys in **both**
`en.json` and `tr.json` (same key order). No new store action, no new writes.

## Pure helpers — `packages/scene-engine/src/lighting.ts` (new, exported from `index.ts`)

```ts
export type FixtureType = 'NONE'|'CHANDELIER'|'PENDANT'|'SPOT'|'LED_STRIP'|'FLOOR_LAMP'|'TABLE_LAMP'|'SCONCE';
export type DeviceTier = 'desktop' | 'touch';
export interface FixtureDims { productId: string; fixtureType: FixtureType; width: number; depth: number; height: number; anchorType: AnchorType }
export interface FixtureProfile { heightFactor: number; offsetY: number; offsetOut: number; gain: number; distance: number; shadowRank: number }
export const FIXTURE_PROFILES: Record<FixtureType, FixtureProfile>;   // NONE = not a light
export const INTERIOR_SLOTS = 4;  export const POINT_DECAY = 2;
export interface LightBudget { interiorSlots: number; interiorShadows: number; exteriorShadows: 1; shadowMapSize: number }
export function lightBudget(tier: DeviceTier): LightBudget;   // desktop: 2 interior casters @1024; touch: 1 @512; interiorSlots identical
export interface RoomBounds { minX; maxX; minZ; maxZ; cx; cz; height; radius: number }
export function roomBounds(room: RoomDocument): RoomBounds;
export interface ResolvedFixtureLight { itemId; slot; fixtureType; position: [number,number,number]; color: string; intensity; distance; decay; castShadow: boolean }
export function resolveFixtureLights(input: { room; scene; fixtures: ReadonlyMap<string, FixtureDims>; preset: { fixtureColor: string; fixtureIntensity: number }; budget: LightBudget }): ResolvedFixtureLight[];  // ≤ interiorSlots, sorted by slot
export interface ExteriorLightParams { direction: readonly [number,number,number]; intensity: number; color: string }
export function exteriorLight(room: RoomDocument, params: ExteriorLightParams, budget: LightBudget): { position; target; intensity; color; shadow: { left; right; top; bottom; near; far; mapSize; bias; normalBias } };
export function kelvinToHex(kelvin: number): string;              // 2000–6500 K, clamped; used by F2
```
Suggested profile values `{heightFactor, offsetY, offsetOut, gain, distance, shadowRank}`: CHANDELIER `{0,−.06,0,1,10,0}`,
PENDANT `{0,−.05,0,.8,8,1}`, SPOT `{0,−.02,0,.5,6,2}`, FLOOR_LAMP `{1,−.12,0,.55,6,3}`, TABLE_LAMP
`{1,−.08,0,.35,4,4}`, SCONCE `{.6,0,.12,.3,4,5}`, LED_STRIP `{.5,0,0,.25,3,6}`. Bulb height =
`item.position.y + heightFactor·product.height + offsetY`; intensity = `preset.fixtureIntensity · gain ·
(fixtures entry?.intensity ?? 1)`; colour = `kelvinToHex(colorTemp)` if set else `preset.fixtureColor`.
Exterior fit: `distance = max(6, radius·3 + height)`, `target = (cx, height/2, cz)`, `position = target +
normalize(direction)·distance`, ortho half extent `radius·1.25 + 0.5`, `near .5`, `far = distance + radius·2 +
height`, `bias −0.0005`, `normalBias .03` (point lights: `−0.0008` / `.02`).
Presets gain `sunDirection: [x,y,z]` in `materials.ts`: DAYLIGHT `[.45,.82,.35]`, COOL_WHITE `[.35,.88,−.30]`,
WARM_EVENING `[.78,.30,.55]` (low, long shadows), DIM `[−.40,.55,−.70]` (moon). No other preset value changes.

## Tests (browser-less)

`packages/scene-engine/src/lighting.test.ts`: `lightBudget` desktop = 1 exterior + 2 interior @1024, touch = 1 @512,
**`interiorSlots` identical on both tiers**; `roomBounds` AABB/centre/radius for a rectangle and the L-shape
`[[0,0],[6,0],[6,3],[3,3],[3,5],[0,5]]`; `resolveFixtureLights`: empty with no fixture products, all fixtures lit
when `lighting.fixtures` is absent, a legacy `fixtureItemId` takes slot 0 and casts, `on:false` entries skipped,
casters never exceed `interiorShadows` and ceiling fixtures rank before floor/table/sconce then by proximity,
chandelier bulb `y = position.y − .06`, floor-lamp bulb `y = position.y + h − .12`, sconce pushed further along the
wall's inward normal, intensity = preset × gain × per-item multiplier with `decay 2` and profile `distance`,
6 fixtures → exactly `INTERIOR_SLOTS` results, deterministic for equidistant fixtures under reversed input,
`colorTemp` overrides the colour; `kelvinToHex` warmer below 3000 K and clamped; `exteriorLight`: outside the room
along the direction, **all 8 corners of the room box inside the ortho frustum and between near/far**,
`far − near < 4·span` and `near > 0`, `mapSize` follows the budget, an L-shape targets its AABB centre.
`packages/scene-schema/src/scene.test.ts` (new): a v1 scene without `lighting.fixtures` parses and re-serialises
unchanged; a `fixtures` entry defaults `on`/`intensity`, rejects `intensity > 3` and `colorTemp 1500`; `fixtures`
survives a parse round-trip. Print the resolved light list for a scene with all five seed lamps from a test.

## Files

Change: `packages/scene-schema/src/index.ts`; `packages/scene-engine/src/{lighting.ts, lighting.test.ts, index.ts}`;
`apps/web/src/lib/device.ts` (new); `apps/web/src/editor/chrome/Walkthrough.tsx` (import the helper only);
`apps/web/src/editor/materials.ts` (`sunDirection`); `apps/web/src/editor/three/{Lights.tsx (new), Viewport.tsx,
PlacedItemMesh.tsx}`; `apps/web/src/editor/sheets/StyleSheets.tsx` (LightingTab copy/badges);
`apps/web/src/i18n/locales/{en,tr}.json`; `packages/scene-schema/src/scene.test.ts` (new).
**Do not touch:** `extrude.ts`/wall geometry, `RoomShell.tsx` (only confirm nothing there casts), `visibility.ts`,
`validation.ts`, `cost.ts`, `CameraRig.tsx`, `WalkthroughRig.tsx`, `zoom.ts`, `OpeningMesh.tsx`, anything under
`apps/api` or `seed/`, the `<Canvas shadows dpr>` props, other numeric preset values, the `LightingPreset` enum.

## Out of scope

Holes/glazing and sun patches; the per-fixture on/off + intensity + colour UI (F2, data model is ready); spot
cones/IES/area lights; emissive bulbs, bloom, GI/AO/probes; time-of-day slider or new presets (`DIM` plays the
moon); server-side lighting validation; walkthrough torch; camera modes, orbit limits, wall fade/thickness.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; rebuild **both** packages (`pnpm --filter @keyif/scene-schema build &&
pnpm --filter @keyif/scene-engine build`) then `pnpm typecheck` again;
`pnpm --filter @keyif/web test:e2e --project=desktop e2e/editor.spec.ts e2e/raised-floor.spec.ts`. Do **not** commit.
Report: number of mounted lights and shadow casters per tier, and what I should look at — DAYLIGHT orbit (one crisp
directional shadow per object, none from walls/ceiling), WARM_EVENING/DIM (direction and colour change, the room
lit mainly by lamps), a 2nd/3rd lamp (exactly 2 cast on desktop, all still light), walkthrough under the chandelier
(no acne on the fixture), a `pointer: coarse` emulation (1 caster, 512 maps), and an old saved design (looks lit,
saving it adds no `fixtures` array until something changes).
