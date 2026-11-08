# M9-1e-A: scan-to-CV3 kitchen adapter (rev 1, 2026-11-09)

Status: spec, awaiting catalog-v2 architect review. Part A of `docs/tasks/mobile/M9-1e-abc-trial-plan.md`. Read-only investigation: no code, DB, process or photo was touched.
Paths are relative to the repo root. The CV3 docs are `docs/tasks/catalog/CV3-03-run-engine.md` (cited §n) and `CV3-04-run-parts.md`.

## 0. Scope and verdict

- **In:** a pure function `kitchenFromScan` takes a room plus its scan boxes and returns `{kitchenRuns, items, report}` (plus `capturedEdits` and a self-validation result). It places Renoda Standart line modules (`renoda-standard-line.v1.json`, 17 templates) in `scene.kitchenRuns[]`.
- **Out:**
  - wardrobe, TV unit, console and sideboard: part B (nearest-look catalogue);
  - islands and peninsulas (D7);
  - hoods, hobs and sinks as products (a hob and a sink are CV2-09 recess guests, not slots: `renoda-standard-line.v1.json` `note`);
  - appliance products in slots (part B fills `slot`);
  - openings and curtains.
- **Owner ground truth for room 01a1bd1f (2026-11-09):**
  - kitchen: the four base cabinets `995bb992`, `09f4abf0`, `58c8a757`, `73262603`; the oven, dishwasher and refrigerator; the two kitchen wall cabinets;
  - `f9e351dd` (1.58x1.21x0.58) is a kitchen **counter/island**: unmatched, reason `ISLAND_NOT_IN_V1`;
  - `a5162ba4` (2.30x1.30x0.59) is a **console**: not kitchen, part B;
  - `852aa2f6` (1.95x0.72) is the TV unit: not kitchen;
  - `aad23b5f` (the 0.13 m "tall cabinet") is not a cabinet (§1).
- **Expected output on the owner's room** (to be confirmed by the fixture test): 4 runs (BASE south, BASE west linked at the corner, WALL south, WALL west), about 16 members, 0 CV3 BLOCKs. Partial matches are expected for the fridge width, the wall-unit height and the oven type (§2, §4).

## 1. Clustering: which boxes form a run

Frame facts (verified in the data and the engine):
- `CapturedObject.position` is the box centre in x/z. **y is the box bottom**: the wall cabinets have y 1.71 + h 0.93 = 2.64, under `ceilingHeight` 2.66 (`packages/scene-schema/src/index.ts:126-142`).
- Width runs along the box's local x. A box facing the room has `rotationY = atan2(n.x, n.z)` of its wall's inward normal. This is the same rule the engine uses for members (`packages/scene-engine/src/runs/layout.ts:57`, CV3-03 §4 I5). The data agrees: south-wall boxes are at -3.14 and west-wall boxes at +1.57.
- Walls come from `wallsOf(room.floorPolygon)` (`polygon.ts:146`; CCW, inward normal = left of the edge). The run's `wallId` is `room.walls[i].id`, and `resolveWall` requires `walls.length === floorPolygon.length` (`wallIds.ts:230-239`).

**Steps (all thresholds are `options`, defaults below):**
1. **Candidates** are boxes of these classes:
   - `kitchen.base_cabinet`, `kitchen.wall_cabinet`, `kitchen.tall_cabinet` (`taxonomy/registry.ts:64-66`);
   - `appliances.oven|range|hob|dishwasher|refrigerator|freezer|microwave`, `kitchen.sink`, `kitchen.countertop`;
   - `storage.cabinet`, but only as a *joiner* (step 4).
   `kitchen.island` and `kitchen.bar_counter` go straight to `unmatched` (`ISLAND_NOT_IN_V1`). Range hoods are evidence (the cooking position), never placed (`NO_TEMPLATE`).
2. **Wall attachment** (per box, nearest wall `i`):
   - the back gap `(signed distance to wall plane) - depth/2` is within +-0.05 m;
   - `|yaw - atan2(n.x, n.z)|` is at most 0.17 rad (10 degrees);
   - the along-wall centre `t` lies inside `[-0.05, L+0.05]`;
   - the depth is at least 0.25 m for cabinets.
   Otherwise `NOT_WALL_ATTACHED`, `YAW_MISMATCH`, `OFF_WALL_END` or `TOO_SHALLOW`. A box 90 degrees off is not attached; it is not swapped (Q6).
3. **Height band** (from the bottom y, ceiling `H`):
   - bottom <= 0.15 and height <= 1.45: **BASE family**. Heights of 1.20 are RoomPlan clutter, so the height is clamped to the template's 0.86 (`HEIGHT_CLAMPED`).
   - bottom <= 0.15 and height >= 1.8: **TALL**.
   - bottom >= 1.0 and top <= H+0.05: **WALL**.
   - anything else (for example 1.45..1.8 tall, or a floating base): `unmatched`, `BAND_AMBIGUOUS`.
4. **Adjacency**, per wall and per band, as a sorted chain on `t`:
   - A run exists only if it holds **kitchen evidence**: a kitchen-class box or an appliance (hood alone is not enough). Wall runs additionally need a wall cabinet.
   - A `storage.cabinet` joins a chain only if it touches a member (gap <= 0.10 m) and has base height. In the owner's room `a5162ba4` is 0.29 m from the last cabinet, so it stays out. That agrees with the owner, but the rule is geometric, not semantic (Q8).
5. **Runs.** One run per (wall, band): `id = kit-w<wallIndex>-<base|wall>`, `wall:{wallId}`, at most 8 (`index.ts:647`).
   - `fixedEnd` is the wall end nearer the first member. Then `inset` is the distance from that end, rounded to 1 cm, and `0` if it is under 0.03.
   - `t` is measured from the fixed end (CV3-03 §3, I3).
6. **Corners.**
   - Candidate pair: two runs of the **same kind** on consecutive walls `i-1`, `i` (cyclic), convex (cross of the directions > 0) and within 5 degrees of 90 (`CORNER_ANGLE_TOL`, `runs/constants.ts:12`).
   - **Link** (`corners.end` of P and `corners.start` of Q, reciprocal) only if both runs have their fixed end at that vertex with `inset = 0`. A corners entry at a fixed end with `inset > 0` is `CORNER_INVALID` (`runs/structural.ts:153-160`). Otherwise leave it **implicit**: the engine resolves it as NONE if a member of each run is within 1.5 m of the vertex (`IMPLICIT_CORNER_REACH`).
   - **Owner.** The run whose box reaches the vertex (back corner gap <= 0.05) is the owner. If both do, the longer run owns and the other is trimmed (`CORNER_TRIMMED`).
   - **Corner type from the data:** the joiner's first box start `s` against the owner depth `d_o`.
     - `s` within 0.08 of `d_o` gives a plain butt (NONE). The joiner offset is then at least `d_o` (`joinerReserve`, CV3-03 §5.3).
     - `s` within 0.10 of 0.9 and a 0.9 m-wide owner box gives `BASE_CORNER_L`, 0.9x0.9 (`l-kose-alt`).
     - A blind corner is undecidable from boxes and is never emitted.
   - **U kitchens:** three runs on walls `i-1, i, i+1` give two links. The middle run's fixed end is the end whose corner is the owner; its other end is a free end with a `corners` entry (the span then runs to the vertex, CV3-03 §3). A member short of the vertex there is a `CORNER_GAP` warning.
   - **Owner room:** `s` = 0.57 against `d_o` = 0.59, so a plain butt. South BASE (fixed END, inset 0) and west BASE (fixed START, inset 0) are linked. The wall runs stay implicit (the south wall run has inset 0.39 and the west one has 0).
7. **Not attached to any wall:** `f9e351dd` (back gap -0.49, `ISLAND_NOT_IN_V1`) and `aad23b5f` (depth 0.13, `t` = 1.87 beyond its wall length 1.202, so `TOO_SHALLOW` and `OFF_WALL_END`). They stay visible and are not hidden.

## 2. Box to modules

Run span in `t` (0 at the fixed end) with boxes `[a_i, b_i]` in order, and a cursor `c` (the end of the last placed module). For box `i` the target is `[max(a_i, c), b_i]`.
- Gap `a_i - c` < 0.03: close it by sliding (the drift goes into `positionErrCm`).
- Gap in `[0.03, 0.15]` (`FILLER_RANGE`, `runs/constants.ts:20`): a FILLER of that width.
- Larger gap: left open as a `RUN_GAP` warning.

**Decomposition of one target width `W`** (cm precision) is a small exhaustive search over multisets of widths:
- **Widths are the template's `params.width.standard`** (`renoda-standard-line.v1.json`, e.g. BASE `[.3 .4 .45 .5 .6 .8 .9 1.0 1.2]`). A remainder of 0.03..0.15 becomes an `alt-dolgu` FILLER (base) or `ust-dolgu` (wall), whose width is free in 0.01 steps (Q1).
- Cost = `100*sum|err| + 0.5/module + 1.0/filler + 2.0 per non-filler module < 0.4`. Ties go to the smaller width spread, then to larger modules first from the fixed end.
- The sum never goes beyond the wall: `sum t1 <= L - inset - RUN_EPS`, otherwise `RUN_OVERFLOW`. The fridge ends 4 mm past the wall in the scan, so this guard matters.
- Example: BASE 1.30 gives `0.8 + 0.5` (cost 1.0). `1.2 + filler 0.1` costs 2.0 and loses.

**Template choice per module** (config keys from `packages/scene-schema/src/configTemplates.ts` and the line JSON):

| Box / position | Template (seedKey, moduleType) | Rule and error |
|---|---|---|
| `oven` / `range` | `firin-alti` (BASE, slot `OVEN_UNDER`) | Width fixed 0.60. Whether it is a freestanding cooker or a built-in oven under a hob is undecidable; `firin-alti` is used and flagged `OVEN_TYPE_ASSUMED`. The slot stays empty (`SLOT_PENDING`). |
| `dishwasher` | `bulasik-makinesi-kapagi` (BASE, `DISHWASHER`) | Width 0.45 or 0.60, nearest. Height 0.86; the scan's 1.20 is clutter. |
| `refrigerator` / `freezer` | `buzdolabi-boy` (TALL_APPLIANCE, `FRIDGE_INT`) | Width fixed 0.60; the scan's 0.80 gives `WIDTH_EXCEEDS_TEMPLATE`, a 0.20 m trailing slack, `partial`. Height snaps to the nearest of `standard [2.17, 2.35]`; the scan's 2.13 gives 2.17 (4 cm). `fridgeSplit` and `hinge` take their defaults. |
| `kitchen.sink` in the scan | `evye-alti` (BASE_SINK) | Width from `standard [.6 .8 .9 1.0 1.2]`. |
| **no sink in the scan** (the owner's room) | `evye-alti` on the base cabinet that is **adjacent to the dishwasher or in front of a window, whichever scores higher**, with width >= 0.6 | Inferred, `SINK_INFERRED`, `partial`. Owner room: `58c8a757` (beside the dishwasher; the west window spans t 0.83..1.99). If no cabinet qualifies, no sink. |
| base cabinet near the hood centre | `cekmeceli-alt` (BASE_DRAWER, widths `[.4 .45 .5 .6 .8 .9]`) | **Convention, not data** (pots drawers under the hob, `DRAWER_CONVENTION`): the module under a hood centre, or the one next to the oven. Drawers vs doors is **not decidable from boxes**. Photo crops could decide it (part 1 of the trial) but are not an input in v1. `drawers:3` and `drawerSplit:equal` take their defaults. |
| other base cabinet | `alt-dolap` (BASE) | `hinge` L/R alternates away from the nearest corner; `shelves` defaults to 1. |
| tall unit (non-appliance) | `boy-dolap` (TALL), width `[.4 .45 .5 .6]` | Height nearest of `[2.17, 2.35]`. |
| wall cabinet | `ust-dolap` (WALL), height from `standard [0.54 0.72 0.9]` | The scan's 0.93 snaps to 0.90 (3 cm). Width from `standard`, filler `ust-dolgu` (`panelOnly`). **The vertical position is derived, not stored:** `top = min(wallUnitBottom 1.45 + max height, ceiling)` (`runs/layout.ts:76-83`, line `wallUnitBottom` 1.45). The scan's bottom is 1.71, so the unit lands 0.26 m lower (`WALL_BOTTOM_FIXED`, `partial`, Q2). |
| open end of a run | no `END_PANEL` by default | CV3-04 closes plinth and cornice ends itself (O3/O7). An `END_PANEL` is added only when the owner's box ends against a perpendicular object (reported, off by default). |

- **Depth.** Always the template's fixed depth (0.60, wall 0.35). The scan depth is reported as `depthErrCm` (the fridge 0.74 gives -14 cm), never used.
- **`PlacedItem` fields:** `id = <runId>-m<index>`, `productId` and `templateRev` and `assetVersion` from `catalog.bySeedKey[seedKey]`, `anchor = CONFIG_MODULE_ANCHOR[moduleType]` (`configTemplates.ts:42`), `runId`, `runOffset`, `origin:'MANUAL'`, `variantId:null`, `config{templateRev,width,height,depth,options,frontFinish,handle,carcass}`.
- **Pose.** `position`, `rotationY` and `wallIndex` are **not** computed by the adapter. It writes a zero placeholder and calls `deriveRuns` / `applyRunPoses` (`runs/layout.ts:181`) so the returned items carry the cache the server stores (CV3-03 §3, I5).
- **Run extras.** BASE runs get `plinth:{height: line.plinthH, recess: line.toeRecess, finish: frontFinish}` explicitly (`RUN_PLINTH_MISMATCH` otherwise, `structural.ts:146-147`) and `worktop:{finish}`. WALL runs get no `cornice` (off by default, CV3-04 O6). `worktop` needs the `custom-furniture-v2` capability (`packages/scene-schema/src/capabilities.ts:9`).

## 3. Finishes (nearest by colour)

- **Source of a box colour:** `colorHints.get(id)` (from the trial's crop colours) over `box.colorHex`. Only **front-bearing** boxes vote (cabinets, wall cabinets, tall units; not appliances or the oven).
- **Space and distance:** sRGB D65 to CIELAB, CIE76 `dE` (Q7). The weighted vote uses box area (`width x height`).
- **Choice:** the winning front-box colour is matched to the line's visible `frontFinish` entries (`white-matt #f2f1ec`, `white-gloss`, `grey-light #c9cbcc`, `anthracite-matt`, `oak-light #c8a77c`, `walnut #6b4a33`). If the best `dE` is above 15, use `white-matt` and add `COLOUR_LOW_CONFIDENCE`. Hidden entries are skipped.
  - Owner room, computed: `58c8a757 #dacfc8` gives `grey-light` (dE 6.8, confident). The wall cabinet `#8f8875` has best `oak-light` at dE 21.8, so low confidence and it does not outvote. Result: **`grey-light`** for the whole kitchen.
- **One finish per run** for fronts (CV3-04 ADR-04-1 style); all runs of the kitchen share it. `plinth.finish` equals the front finish (`frontFinish` id, CV3-04 O6).
- `carcass`: `white`, except `anthracite-matt` gives `anthracite` and `oak-light` gives `oak-light`. `handle`: `bar-steel` (no data; `HANDLE_DEFAULT`).
- **Worktop** (`run.worktop.finish`, a `worktop` id: `white-stone #e9e6df`, `grey-concrete`, `oak`, `black-compact`, `white-quartz`):
  - if the scan has a `kitchen.countertop` box with a colour, nearest by `dE` with the same threshold;
  - otherwise the **first visible option, `white-stone`**, flagged `WORKTOP_DEFAULTED` (the scan has no countertop; cabinet colour must not drive it). The owner's room has none.

## 4. Report

```ts
type BoxStatus = 'matched' | 'partial' | 'unmatched';
interface BoxReport {
  objectId: string; category: string; status: BoxStatus;
  runId?: string; moduleIds: string[];
  errCm: { widthSpan: number; position: number; height: number; depth: number; wallBottom?: number }; // signed, snapped minus scanned
  reasons: ReasonCode[]; hidden: boolean;
}
interface KitchenScanReport { boxes: BoxReport[]; runs: { id; wallIndex; kind; members: number; slackCm: number }[];
  summary: { matched: number; partial: number; unmatched: number; maxAbsErrCm: number }; options: ResolvedOptions }
```
- **matched:** the box is consumed, every `|err|` <= 2 cm, and only informational reasons.
- **partial:** consumed, but any `|err|` > 2 cm, or an inferred or assumed element (`SINK_INFERRED`, `OVEN_TYPE_ASSUMED`, `DRAWER_CONVENTION`, `WALL_BOTTOM_FIXED`, `WIDTH_EXCEEDS_TEMPLATE`, `COLOUR_LOW_CONFIDENCE`).
- **unmatched:** not consumed. Reasons: `ISLAND_NOT_IN_V1`, `NOT_WALL_ATTACHED`, `OFF_WALL_END`, `TOO_SHALLOW`, `YAW_MISMATCH`, `BAND_AMBIGUOUS`, `NO_TEMPLATE` (hood), `NOT_KITCHEN` (non-adjacent storage), `REMOVED_BY_REPAIR`.
- Heights of 1.20 on base boxes give `HEIGHT_CLAMPED` with a -34 cm `height` error, which is informational and does not by itself cause `partial` (known RoomPlan inflation, trial plan §2).
- **Hiding.** `capturedEdits` gets `{capturedId, hidden:true}` for each **consumed** box. `replacedByItemId` is one item to one box and its ids must be unique (`index.ts:545-580`), so it cannot map several modules to one box. `hidden` is applied by `effectiveCapturedObjects` (`capturedEdits.ts:42`). Unmatched boxes stay visible. At most 150 edits.
- **Expected owner-room table (prediction, the test pins it):**

| Box | Result |
|---|---|
| `995bb992` (1.30) | matched: `alt-dolap` 0.8 + 0.5 |
| oven (0.63) | partial: `firin-alti` 0.6, `OVEN_TYPE_ASSUMED`, slot pending |
| `09f4abf0` (1.30) | partial: 0.8 `cekmeceli-alt` + 0.5, `DRAWER_CONVENTION` |
| `58c8a757` (0.66) | partial: `evye-alti` 0.6 + filler 0.04, `SINK_INFERRED` |
| dishwasher (0.62) | matched: width -2 cm, slot pending |
| `73262603` (0.41) | matched: `alt-dolap` 0.4 |
| fridge (0.80) | partial: 0.6, `WIDTH_EXCEEDS_TEMPLATE`, slack 0.18 m |
| wall cab 2.42 | partial: 1.2 + 1.2 at h 0.90, `WALL_BOTTOM_FIXED` -26 cm |
| wall cab 0.71 | partial: 0.6 + filler 0.1, `WALL_BOTTOM_FIXED` |
| 2 hoods, `f9e351dd`, `aad23b5f`, `a5162ba4`, `852aa2f6` | unmatched (`NO_TEMPLATE`, `ISLAND_NOT_IN_V1`, `TOO_SHALLOW`+`OFF_WALL_END`, `NOT_KITCHEN`, `NOT_KITCHEN`) |

## 5. API surface

**Recommendation: `packages/scene-engine/src/kitchenFromScan/` (index.ts re-exported), not `tools/`.**
- **For scene-engine:** it is already a dependency of `apps/api`, `apps/web`, `apps/worker` and `apps/mobile` (their `package.json`), so the mobile save flow can call it unchanged. It needs `layoutRuns`, `deriveRuns`, `validateScene`, `wallsOf` and `resolveWall`, which are internal to that package. `tools/` is Python and ops scripts with no TS runner for the engine.
- **Against:** it enlarges the public surface of the package and is trial-quality code. Mitigation: export only `kitchenFromScan` and the types, keep the heuristics in unexported files, and keep thresholds in `options`.
- It must stay free of `fs`, `Intl` and network (it runs on Hermes). The line JSON is passed in, never read.

```ts
export function kitchenFromScan(input: KitchenFromScanInput): KitchenFromScanResult;
interface KitchenFromScanInput {
  room: RoomDocument;                    // walls[] ids required; stored polygon CCW (signedArea > 0), else ok:false
  boxes?: readonly CapturedObject[];     // default room.capturedObjects
  catalog: {
    templates: TemplateCatalog;          // templateCatalogOf(...) of the line, real revisions (templateCatalog.ts:72)
    bySeedKey: Record<SeedKey, { productId: string; templateRev: number; assetVersion: number }>; // 17 keys
    products: ReadonlyMap<string, ProductDims>;   // the template products (validateScene input)
  };
  colorHints?: ReadonlyMap<string, string>;       // captured id -> #rrggbb (crop colours), over colorHex
  options?: Partial<KitchenScanOptions>;          // thresholds of section 1 to 3
  idPrefix?: string;                              // default 'kit'
}
interface KitchenFromScanResult {
  ok: boolean;                           // false: no walls, CW polygon, or CV3 BLOCKs remain after repair
  kitchenRuns: KitchenRun[]; items: PlacedItem[]; capturedEdits: CapturedEdit[];
  report: KitchenScanReport;
  validation: { cv3Blocks: PlacementIssue[]; otherBlocks: PlacementIssue[]; warnings: PlacementIssue[] };
}
```
- **Wall mapping.** `wallIndex i` is the polygon edge `i` as stored; `wallId = room.walls[i].id`. The adapter never mints ids. A room without `walls` returns `ok:false, reason NO_WALL_IDS`. The server mints ids on room write (CV3-01a), so the caller saves the room first.
- **Self-validation.** The function builds `{...emptyScene(roomId), items, kitchenRuns, capturedEdits}` and calls `validateScene(room, scene, products, {templates, skipWalkway:true})` (`validation.ts:864`).
  - `cv3Blocks` are BLOCKs whose code is `RUN_*`, `CORNER_*`, `BLIND_CORNER_CLEARANCE`, `WALL_UNIT_OVER_WINDOW`, `SLOT_*`, `CONFIG_*`, `RUN_PART_INVALID` or `ITEM_DUPLICATE_ID`.
  - **Repair (at most 3 passes):** for each BLOCK, drop the named member's module into `unmatched` with `REMOVED_BY_REPAIR`, shrink the run or unlink a corner, and re-run. If `cv3Blocks` remain, return `ok:false`. The adapter never returns a scene it knows will be rejected.
  - Other BLOCKs (a remaining visible box overlapping a module, for example the island) go to `otherBlocks` and do not fail `ok`.
- **Caller duties:** send `X-Scene-Capabilities: custom-furniture-v1, custom-furniture-v2` and have `CUSTOM_FURNITURE_ENABLED` on (`capabilities.ts:16-18`). The save is the normal design PUT, and the server re-validates. A kitchen run counts as one placement and its members are free (`placementCount`, `customFurniture.ts:361`).
- **Determinism.** Same input, same output, with no `Date` or `Math.random`. The ids derive from the wall index and the member index.

## 6. Tests (`packages/scene-engine/src/kitchenFromScan/*.test.ts`, vitest)

- **Catalogue.** Build the real one from `loadRenodaLine()` (`carcass/lineData.testkit.ts:48`) through `templateCatalogOf` with placeholder product ids `tpl-<seedKey>`. Do **not** use `runs.testkit.ts` `templates()` (`:44`): its revisions are empty, so `CONFIG_INVALID` would never run.
- **Common assertion** (helper `expectCleanKitchen`), run on every case:
  1. `layoutRuns(room, scene, products, templates)` (`runs/layout.ts:130`): every run has a frame, no `detach`, and every member has `derived` and `pose`.
  2. `validateScene(...)`: `cv3Blocks.length === 0`.
  3. `applyRunPoses` is idempotent (second call returns the same object).
  4. Every `config` passes `resolveConfig` (`config.ts:91`) and every width is in `standard` or a filler width in 0.03..0.15.
  5. The output survives `SceneDocumentSchema.parse` and `KitchenRunSchema` (strict).
- **Synthetic** (6 x 5 m rectangular rooms and an L-shaped room, boxes generated with RoomPlan-like noise of +-3 cm and the y bottom convention):
  - Straight: 4.2 m BASE + 2.4 m WALL on one wall, hood + oven in the middle. Expected: 1 BASE run and 1 WALL run, no `RUN_GAP`, run length within 5 cm of the scan.
  - L: two BASE runs at 90 degrees, one box reaching the corner. Expected: linked reciprocal `corners`; a second variant with a 0.9 m box gives `BASE_CORNER_L`.
  - U: three BASE runs and two corners. Expected: two links, no `CORNER_COLLISION`.
  - Negatives: a box 0.3 m off the wall, a 90 degrees-yawed box, an island, a 1.6 m-tall base box, a hood alone (no run), a room without `walls`, a CW polygon, a box ending 4 mm past the wall end (`RUN_OVERFLOW` avoided).
  - Property: 200 seeded random straight kitchens (`rng`, `runs.testkit.ts:112`) always satisfy the common assertion.
- **Owner room fixture** (`ownerRoomBd1f.fixture.ts`, numbers only):
  - polygon, 8 synthetic wall ids `w0..w7`, `ceilingHeight 2.6604`, the 5 openings (the west window matters: wall 7, offset 0.8267, width 1.1657, sill 1.2593);
  - the 18 boxes of section 4 with x, y, z, rotationY, width, height, depth, category and colorHex rounded to 1 mm. No ids from the DB, no URLs, no photos (the room id appears only in a comment).
  - It also holds the non-kitchen neighbours that must stay out: `a5162ba4`, `852aa2f6`, `5ef713ba`.
  - Asserts: the table of section 4 (statuses and reasons); `grey-light`; `white-stone` flagged `WORKTOP_DEFAULTED`; the run structure (2 BASE linked, 2 WALL implicit); `cv3Blocks` empty; the `capturedEdits` hide exactly the consumed boxes; `f9e351dd` and `aad23b5f` are unmatched and not hidden; `ok === true`.
  - Golden snapshot of `{kitchenRuns, items(config only), report.summary}`.
- **Repair test:** an input crafted to cause `RUN_MODULE_OVERLAP` and `CORNER_COLLISION` (a joiner box starting inside the owner depth) is repaired to `cv3Blocks = []` with `REMOVED_BY_REPAIR` in the report.

## 7. Open questions

1. **Free widths.** Is "standard width + free 0.03..0.15 filler" an acceptable reading of "never free sizes"? The line allows any 0.01 step in the range (`min..max, step 0.01`). Stepped widths would cut the error to under 5 mm but are not catalogue sizes; `widthPolicy:'stepped'` could be an option.
2. **Wall unit height.** The line fixes `wallUnitBottom` 1.45 (`layout.ts:76`), so the scanned units (bottom 1.71, top 2.64, nearly to the ceiling) land 0.26 m lower. Accept as `partial`, or propose a per-run bottom override to CV3 (a new scene field, new capability key, rollback floor)?
3. **Hidden vs replaced.** Consumed boxes are hidden with `capturedEdits.hidden`. That never touches the room document. Is the "restore scan" behaviour in the editor acceptable? And the oven, dishwasher and fridge slots stay empty until part B supplies guests: should those three boxes stay visible meanwhile (overlapping the modules)?
4. **Oven type, hob, sink.** Cooker vs built-in oven is undecidable from boxes; the sink is inferred (adjacent to the dishwasher or under a window). The hood centre could place a hob recess guest (CV2-09) in a later step. Accept the inference, or require a `kitchen.sink` box?
5. **Island and peninsula (D7).** The owner confirmed `f9e351dd` is a kitchen counter. It is reported as unmatched. Later modelling options: (a) a BASE run on a `structures` interior-wall face, a `{structureId, side}` run (`index.ts:586`) with a virtual structure; (b) a CV3 island extension (new run kind). Which one for CV3-10, or does the island stay a captured box until then?
6. **Yaw 90 degrees.** Should a box with width and depth swapped (yaw off by pi/2) be accepted with swapped dimensions? Not known whether RoomPlan produces it for cabinets.
7. **Colour.** How reliable is `colorHex` (RoomPlan averages) against the crop colours? CIE76 vs CIEDE2000 and the dE 15 threshold are unvalidated; part 1 of the trial should supply `colorHints`.
8. **Storage joiners.** The rule "touching (gap <= 0.10 m) base-height `storage.cabinet`" would absorb a sideboard butted to the kitchen. Is a purely geometric rule enough, or should `NOT_KITCHEN` be decided by the owner's labelling in the trial?
9. **Seed data.** Are the 17 template products seeded and ACTIVE in `keyif_m9` (CV3-02c), with `available` true? I did not query the DB. `bySeedKey` needs their ids and `currentRev`.
10. **Schema line drift.** The brief cites `KitchenRunSchema` at `index.ts:579`; in this branch it is at `:598` (`KitchenRunWallRefSchema` `:586`, `kitchenRuns` max 8 `:647`).
