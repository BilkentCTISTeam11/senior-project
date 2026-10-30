# CV3-02 — Parametric carcass geometry, configured item rendering, Renoda line seed, performance gate

ClickUp: `z8tj1hrvfd` (parent `z8tj1hrvfa`). Status: spec rev 2.2, 2026-10-30 (rev 2.1 records the 02a
implementation deviations and the decisions on its code review, [CV3-02a-code-review.md](CV3-02a-code-review.md), §14; rev 2.2 records the
02c review decisions in §11).
Rev 1 had an independent architect review ([CV3-02-architect-review.md](CV3-02-architect-review.md), APPROVE WITH
CHANGES, F1–F11); all findings are accepted and applied (§13). Plan: [CV3-00](CV3-00-custom-furniture-plan.md) §4.3, §5.1–5.3, §8. Builds on
[CV3-01a](CV3-01a-contracts.md) rev 2.2 and [CV3-01b](CV3-01b-config-tables.md) rev 2.2. Branch `feature/cv3-01a`
(HEAD 22fcbdd).

## 1. Scope
In: the module envelope contract; a pure, deterministic Part list per `ConfigModuleType` (geometry now, cut lists
later) with golden snapshots; a well-known option registry with feasibility checks; merged meshes per material
slot; cabinet materials; a web `ConfiguredItemMesh`; line carcass defaults in the editor catalogue (frozen after
DRAFT); the frozen Renoda standard line and an idempotent seed CLI; budget tests; a phone performance gate.
Out: run drawing (plinth along runs, worktop, cornice) (03/04); appliance placement in slots (06); palette and
configure UI (05a); prices (05b/07); cut lists and drawings (CV3-10).
Flag `CUSTOM_FURNITURE_ENABLED` stays off.

**Order and split:** **02a** engine (envelope, parts, registry, feasibility, mesh, budgets, line data as a shared
package file, carcass defaults in the catalogue) → **02c** seed CLI (needs 02a's data) → **02b** web rendering and
the perf gate (uses the seeded design).

## 2. Verified current state (HEAD 22fcbdd)
| Fact | Source |
|---|---|
| `MeshData` exported; `facingQuad`, `mergeMeshData`, `baseboardSegment` private; flat normals, 12 tris per box. | `scene-engine/src/extrude.ts:45`, `:254`, `:276`, `:1176` |
| Configured items render as a proxy (`modelUrlOf` null for `config`). Item fade writes opacity into the item's materials every frame; recess masks attach one host's uniforms to its material and need per-instance clones. | `PlacedItemMesh.tsx:752-763`, `:1232-1239`; `shellFade.ts:50-59`; `recessMaterials.ts:151-170`, `:271-275` |
| `Viewport` returns early (`:110`) before the item loop; `effectiveProduct` makes a fresh object per render. | `Viewport.tsx:110`, `:146`; `itemDims.ts:32-42` |
| Plan: base module top at worktop height (CV3-00 §4.3); `mutfak-modulu` accepts recessed guests. | `CV3-00:175`; `migrations/20261030120100_cv3_kitchen_module_leaf/migration.sql:55` |
| FILLER and END_PANEL anchor FLOOR in `CONFIG_MODULE_ANCHOR`. | `configTemplates.ts:42-54` |
| `updateLine` accepts `carcassDefaults` at any time. | `config-lines.service.ts:348-355` |
| `Product.sku` is the vendor stock code (not unique, used by CSV import). | `schema.prisma`; vendor imports |
| `PerfMeter` uses a 20 s window; the mobile app opens only `/editor/:designId`. | `apps/web/src/embed/PerfMeter.tsx`; `apps/mobile/src/editor/bridge.ts:84` |
| Appliance category slugs `firin`, `buzdolabi`, `bulasik-makinesi`, `mikrodalga` exist. | catalogue tree |

## 3. Module envelope contract (02a)
- A module's `width × height × depth` is its **placement envelope**, the box used for footprints, collisions,
  mounting and recess hosting.
- **Floor modules (BASE*, TALL*, FILLER, END_PANEL on the floor):** the envelope runs from the floor to the top. For
  base modules the top is the **worktop top**: `height = plinthH + carcassH + worktopT` (Renoda line: 0.10 + 0.72 +
  0.04 = 0.86). The plinth zone (bottom `plinthH`) and the worktop zone (top `worktopT`) are always reserved;
  `inRun` only decides who draws them: a standalone module draws its own plinth and a worktop-thickness top panel; in
  a run the run draws them (04). Tall modules have a plinth zone and no worktop zone.
- **Wall modules:** envelope = carcass box.
- **Depth:** envelope depth = carcass depth + front thickness + front gap (base 0.58 + 0.018 + 0.002 = 0.60). Handles
  stand proud of the envelope and are not part of it (hardware).
- **Corner modules:** `width` and `depth` are the two legs of the L (BASE_CORNER_L 0.90 × 0.90 measured along the
  two walls); the carcass depth of each leg comes from the line (`baseDepth`).
- The kitchen run's plinth height (01a `KitchenRun.plinth.height`) must equal the line's `plinthH`; 03 validates
  this, and the field becomes the line's value for runs of that line.
- Sink and hob recess guests bind to the module's envelope top (= worktop top), so they sit in the 04 worktop.

## 4. Part model (02a, `packages/scene-engine/src/carcass/`)
```ts
type MaterialSlot = 'carcass' | 'front' | 'handle' | 'glass';
interface Part {
  key: string;            // stable; order: carcass parts, then fronts left→right, bottom→top, then hardware
  role: 'SIDE'|'BOTTOM'|'TOP'|'RAIL'|'BACK'|'SHELF'|'DIVIDER'|'PLINTH'|'WORKTOP_STUB'|'DOOR'|'DRAWER_FRONT'
      |'GLASS_PANE'|'FILLER'|'END_PANEL'|'HANDLE';
  kind: 'PANEL' | 'HARDWARE';               // handles are hardware (not in the cut list)
  visible: boolean;                         // reserved: invisible parts (drawer boxes) come later
  sizeMm: [length: number, width: number, thickness: number];   // integers in 0.1 mm units
  thicknessAxis: 'x' | 'y' | 'z';          // module-local axis of the thickness
  positionMm: [x: number, y: number, z: number];   // centre, 0.1 mm integers; origin bottom-centre, front +Z
  slot: MaterialSlot;
  grainAlongLength: boolean | null;         // null = no grain
  edges?: { lengthA?: boolean; lengthB?: boolean; widthA?: boolean; widthB?: boolean };   // banding
}
```
- Pure and deterministic; integer 0.1 mm sizes; when fronts or drawers divide a span, the remainder goes to the last
  one so sums are exact. No three.js.
- **Constants** from the line's `carcassDefaults` (all six keys required for lines that are not DRAFT): panelT 0.018,
  backT 0.008, plinthH 0.10, worktopT 0.04, toeRecess 0.05, wallUnitBottom 1.45; plus engine constants: front
  thickness 0.018, front gap 0.002, edge gap 0.0015, handle bar 0.128 × 0.012 × 0.03, knob 0.03.
- **Generators** are chosen by `moduleType` plus the first slot kind:
  BASE (doors/shelves), BASE + OVEN_UNDER (niche 0.595 above an optional drawer), BASE + DISHWASHER (one full
  integrated front over an open carcass-less niche, plinth zone reserved), BASE_SINK, BASE_DRAWER, BASE_CORNER_L
  (two legs, bi-fold door pair), BASE_CORNER_BLIND (one carcass, single door, blind panel on `blindSide`), WALL,
  WALL_CORNER, TALL, TALL_APPLIANCE + OVEN_TALL (niche 0.595, drawers below, door above), TALL_APPLIANCE +
  FRIDGE_INT (integrated fridge: carcass with two fronts, split at `fridgeSplit` mm from the floor, default 0.82),
  FILLER (front panel; on a floor run or, with `mount: 'WALL'`, on wall runs), END_PANEL (carcass panel).
- **FILLER and END_PANEL on walls:** they gain a WALL variant through a separate template each (FILLER_WALL and
  END_PANEL_WALL are not new enum values; the seed creates WALL-anchored products using moduleType WALL with
  `doors: 0` and a `panelOnly: true` option) so the existing anchor map stays unchanged.
- **Rev 2.1 engine constants (review 14):** the corner leg envelope depths are engine constants, `BASE_LEG_DEPTH`
  0.60 and `WALL_LEG_DEPTH` 0.35 (the line has no depth key). A line with other module depths needs a new carcass key
  or a single-value declared option (`legDepth`) before it is seeded. A floor FILLER or END_PANEL taller than
  `FLOOR_TALL_MIN_HEIGHT` (1.2 m) is a tall-run part (no worktop zone); at or below it, a base-run part.
- **Rev 2.1 blind corner pull-out (review 8, for 03):** the blind part equals the run depth (`BLIND_PART_W` = 0.60),
  so the perpendicular run's carcass covers it. The perpendicular run's fronts (0.018 + 0.002) and handles (up to
  `HANDLE_OVERHANG_MAX` 0.035) still stand in front of that line, so 03 `resolveCorner` must pull the blind module out
  from the corner wall by at least front + gap + handle overhang (about 0.055 m), or fill the gap with a filler, so the
  door clears the neighbour's fronts. 03 pins the number with a test.

## 5. Well-known options and feasibility (02a)
- `WELL_KNOWN_OPTIONS` registry (engine): `doors` (0|1|2), `hinge` ('L'|'R'), `drawers` (0–4), `drawerSplit`
  ('equal'|'top-small'), `shelves` (0–5), `glass` (boolean, only on WALL/TALL), `blindSide` ('L'|'R'),
  `fridgeSplit` (mm), `panelOnly` (boolean). Each entry declares its type, allowed module types and the shape it
  must be declared with.
- **Write-time check** (admin revision create, CV3-01b path): every declared well-known key matches the registry,
  and `carcassFeasibility(moduleType, payload, line)` passes for every standard size × every declared value
  combination: door width 0.25–0.60 m per leaf, drawer front ≥ 0.10 m, shelf pitch ≥ 0.12 m, niche fits. Failure →
  422 with the first infeasible combination.
- **Runtime:** `resolveConfig` adds the rejection reason `infeasible` for configs that pass ranges but not
  feasibility (e.g. a custom width with a single door wider than 0.60 m).
- No payload v2: layout stays in options; `payload.layout` stays refused.
- **Golden snapshots:** Part lists for every seed template at min/standard/max and every option value are stored
  as test snapshots; any change is a reviewed geometry change.

## 6. Mesh and budgets (02a)
- `boxMesh(sizeMm, positionMm, thicknessAxis, grainAlongLength)` in `carcass/mesh.ts` (quad conventions as
  `extrude.ts`, metre UVs, grain rotates UVs); export `mergeMeshData` from `extrude.ts`.
- `partsToMeshData(parts) → Partial<Record<MaterialSlot, MeshData>>`: ≤ 4 meshes per module (carcass, front,
  handle, glass).
- **Budget tests:** the full cross-product of every seed template's standard sizes × declared option values ≤ 600
  triangles and ≤ 4 slot meshes; a 25-module U fixture ≤ 15 000 triangles.

## 7. Materials (02a keys, 02b web)
- Keys (no `/`): fronts `front.white-matt`, `front.white-gloss`, `front.grey-light`, `front.anthracite-matt`,
  `front.oak-light`, `front.walnut`; carcass `carcass.white`, `carcass.anthracite`, `carcass.oak-light`; handles
  `handle.bar-steel`, `handle.bar-black`, `handle.knob-steel`, `handle.gola` (no handle part; a recessed rail on the
  carcass); glass `glass.clear` (only for `GLASS_PANE` parts when `glass: true`; not a front choice).
- Web `CABINET_MATERIALS`: flat paint keys have no textures; wood keys use a 512² procedural grain texture.
- **Textures are shared per key; materials are per module instance** (same shader program, so no extra compile or
  draw). This keeps item fade and recess masks isolated per module. Recess masks apply to the whole module group's
  materials. Handles do not cast shadows.

## 8. Editor catalogue (02a)
`GET /config-lines/:id/options` also returns `carcassDefaults` (all six keys); `TemplateCatalogEntry.lineCarcass`;
share responses include it. **Freeze:** `carcassDefaults` may change only while the line is DRAFT (service check +
DB trigger); later changes need a new line. Parity test web/API.

## 9. Web rendering (02b)
- `ConfiguredItemMesh`: geometry rebuilt on `(productId, templateRev, geometry-relevant config hash, line
  carcass)`; materials rebuilt on finish ids only; renders from the **pinned** revision with hidden finishes allowed
  (stored items keep their look); disposes geometries and per-instance materials on change/unmount; missing data or
  a `resolveConfig` rejection → the existing proxy box.
- `PlacedItemMesh` routes configured items to it; outline, selection ring, hover, drag, fade and recess masks keep
  working on the module group.
- **Memo:** `effectiveProduct` moves into `PlacedItemMesh` (computed with `useMemo` on product identity + config
  object identity), so `Viewport` stays a plain loop and `memo(PlacedItemMesh)` hits.
- `toGeometry` moves to `three/meshData.ts`, shared with `RoomShell`.

## 10. Performance gate (02b)
- The dev seed (02c) creates a design "CV3 perf — U mutfak" with 25 configured modules on three walls in a local
  room; it is opened through the normal `/editor/:designId` URL (web and the mobile dev build).
- Automated: budget tests (§6); an R3F smoke that the seeded scene mounts with ≤ 100 slot meshes; draw calls and
  triangles read from `renderer.info` in a dev overlay next to fps.
- **Phone (owner):** first measure an empty room in Low Power Mode to confirm the device's frame cap. Gate on the
  seeded design while orbiting for 60 s (three consecutive 20 s PerfMeter windows): **Low Power Mode p50 ≥ 29 and
  p10 ≥ 25; normal mode p10 ≥ 45.** Record fps, draw calls and triangles in `CV3-02-validation.md`. Fallback if it
  fails: merge static modules per run (CV3-00 §8). This replaces the plan's single "30 fps" figure, which would make
  the Low Power frame cap itself the floor.

## 11. Renoda standard line and seed (02c)
- Frozen data `packages/catalog-manifest/data/renoda-standard-line.v1.json` (shared so the engine tests read it in
  02a): line `renoda-standart` (KITCHEN, all six carcass defaults), options (§7), 17 templates (rev 2.1 table; the data file is the
  source):

| Template | moduleType (+ slot) | Width (standard) | Height (envelope) | Depth (envelope) | Options |
|---|---|---|---|---|---|
| Alt dolap | BASE | 0.30–1.20 (0.30, 0.40, 0.45, 0.50, 0.60, 0.80, 0.90, 1.00, 1.20) | 0.86 | 0.60 | doors by width (1 ≤ 0.60 < 2), hinge, shelves 0–2 |
| Evye altı | BASE_SINK (no slot) | 0.60–1.20 (0.60, 0.80, 0.90, 1.00, 1.20) | 0.86 | 0.60 | doors by width, hinge |
| Çekmeceli alt | BASE_DRAWER | 0.40–0.90 (0.40, 0.45, 0.50, 0.60, 0.80, 0.90) | 0.86 | 0.60 | drawers 2–4, drawerSplit |
| Fırın altı | BASE + OVEN_UNDER | 0.60 | 0.86 | 0.60 | drawers 0/1 |
| Bulaşık makinesi kapağı | BASE + DISHWASHER | 0.45/0.60 | 0.86 | 0.60 | — |
| L köşe alt | BASE_CORNER_L | 0.90 × 0.90 | 0.86 | legs | — |
| Kör köşe alt | BASE_CORNER_BLIND | 1.00–1.20 (1.00, 1.10, 1.20) | 0.86 | 0.60 | blindSide, hinge, shelves 0–1 |
| Üst dolap | WALL | 0.30–1.20 (same standards) | 0.54/0.72/0.90 | 0.35 | doors by width, hinge, shelves 0–2, glass |
| Üst dolap (kısa) | WALL | 0.30–1.20 (same standards) | 0.36 | 0.35 | doors by width, hinge, shelves 0–1, glass |
| Köşe üst | WALL_CORNER | 0.60 × 0.60 | 0.72/0.90 | legs | — |
| Açık raf | WALL | 0.30–1.20 | 0.36 | 0.35 | doors 0, shelves 1 |
| Üst dolgu | WALL (panelOnly) | 0.03–0.15 | 0.36–0.90 | 0.35 | — |
| Boy dolap | TALL | 0.40–0.60 | 2.00–2.40 (2.17, 2.35) | 0.60 | two rows split at wallUnitBottom, doors by width, hinge, shelves 3–5 |
| Fırın boy | TALL_APPLIANCE + OVEN_TALL | 0.60 | 2.00–2.40 (2.17, 2.35) | 0.60 | drawers 1/2 |
| Buzdolabı boy | TALL_APPLIANCE + FRIDGE_INT | 0.60 | 2.01–2.40 (2.17, 2.35) | 0.60 | fridgeSplit 700–1000 mm, hinge; three fronts |
| Alt dolgu | FILLER | 0.03–0.15 | 0.86 | 0.60 | — |
| Yan panel | END_PANEL | 0.018 | 0.86–2.40 (0.86, 2.17, 2.35) | 0.60 | — |
  Rev 2.1: door counts follow width when `doors` is not declared (one door up to 0.60, two above), because a declared
  1/2 cannot pass the write-time check over every size. Tall heights 2.17 / 2.35 meet the tops of 0.72 / 0.90 wall
  units hung at 1.45 (review 5). Sinks and hobs are CV2-09 recess guests (CV3-00 §4.3), so no template has a SINK or
  HOB slot. Steps: widths 0.01; wall heights 0.18; tall heights 0.01; dishwasher widths 0.15.
- **Seed key:** new column `product_config_templates.seed_key` (nullable, unique per line; migration in 02c); the
  seed never uses `sku`.
- **Seed CLI** (`apps/api/src/config-lines/seed/`, run in a Nest application context, compiled `dist` entry with the
  JSON bundled): `config-line:seed --actor-email <active ADMIN> [--apply] [--activate] --expect-database <name>`.
  Preconditions checked first (bootstrap plans, leaf, appliance categories, actor). Dry-run by default; idempotent:
  line by slug, template by `(line, seed_key)`, a revision appended only when the payload differs after category
  slugs resolve to ids; options added/hidden only; templates never deleted; concurrent runs safe (advisory lock).
  Dev `prisma/seed.ts` runs it (actor = dev admin) and creates the perf design. Live runs need the owner's go and a
  backup.
- **Rev 2.2 (02c review, [CV3-02c-review.md](CV3-02c-review.md); runbook [CV3-02c-seed-runbook.md](CV3-02c-seed-runbook.md)):**
  - Admin edits to a seed template are kept by default. A seed template whose current payload or default size differs from the data is a `note`, and nothing is written for it. Only `--revise-templates` appends one revision per such template back to the data (compare-and-set on the planned `baseRev`). Admin line edits (name, labels, hidden flags, extra options or templates) are always kept.
  - The plan is the contract: the line PATCHes start from the planned `contentVersion` and write the planned option catalogue. A line changed after the plan read stops the run (`CONFIG_LINE_VERSION_CONFLICT` → refusal, nothing more written).
  - The advisory lock waits at most 60 s (`lock_timeout`, `55P03` → refusal). A lost lock connection refuses the next write.
  - The plan and refusals name the server as host:port next to the database name.
  - The dev perf design is opt-in: `CV3_PERF_SEED=1` with `PERF_PASSWORD` (no default), and only against a `keyif_cv3*` database on localhost:5432. It is owned by the local END_USER `perf@keyif.local`, because designs are customer-only.
  - The compiled entry requires the data from the installed `@keyif/catalog-manifest` package (exported data file), rather than bundling a copy.

## 12. Tests and acceptance
- Engine: envelope rules per type; determinism; exact integer sums; golden snapshots; feasibility (seed data passes,
  known-bad combinations fail with the right reason); budgets over the full cross-product; registry validation at
  revision write (API).
- Web: geometry/material rebuild keys; disposal; proxy fallback; memo hit; **fade and recess isolation between two
  modules sharing a finish**; outline/drag unchanged.
- API: carcass defaults in the options read; freeze after DRAFT (service + trigger); parity.
- Seed: dry-run writes nothing; apply creates 1 line + 17 templates once; re-run no-op; payload change appends one
  revision; concurrent runs; `--expect-database` refuses a wrong DB; `keyif_cv3_e2e` only.
- Phone gate (§10) recorded.
- `pnpm -r typecheck`, lint, touched suites, migration chain (02c migration), full API e2e on `keyif_cv3_e2e` / Redis 10.

## 13. Review disposition (rev 1 → rev 2)
| Finding | Change |
|---|---|
| F1 BLOCKING envelope | §3 envelope contract; heights 0.86; run plinth = line plinthH |
| F2 BLOCKING shared materials | §7 shared textures, per-instance materials; isolation tests |
| F3 options feasibility | §5 registry, write-time and runtime feasibility, golden snapshots |
| F4 carcass defaults mutable | §8 freeze after DRAFT; all six keys |
| F5 template/type fit | §4 generators by type + slot; dishwasher as BASE + slot; wall fillers via WALL panelOnly; fridge fronts |
| F6 cut-list soundness | §4 Part fields (sizeMm integers, thicknessAxis, grain, edges, hardware, visible) |
| F7 seed CLI | §11 seed_key column, Nest context, dist entry, expect-database, preconditions, lock |
| F8 phone gate | §10 seeded design via normal URL; thresholds; renderer.info |
| F9 memo and rebuild keys | §9 |
| F10 material keys and slots | §7 aligned keys, glass slot, no plinth slot, texture sizes, handle shadows |
| F11 order and tests | §1 order 02a → 02c → 02b; data in shared package; §12 tests |

## 14. Rev 2.1 — 02a implementation deviations and code-review decisions (2026-10-30)
Code review: [CV3-02a-code-review.md](CV3-02a-code-review.md) (findings 1–15), APPROVE WITH CHANGES; all applied.

**Implementation deviations (accepted):**
| Item | As implemented |
|---|---|
| Door count by width | When `doors` is not declared, one door up to 0.60 m and two above (`AUTO_SINGLE_DOOR_MAX`). |
| Shelf pitch | Clear compartment height ≥ 0.12 m; the wall templates were split rather than lowering shelf counts (decision 4). |
| Write-time sizes | Every on-step size plus the standard sizes, min, max and the product's default size (review 10); falls back to min/standards/max over `FEASIBILITY_COMBINATIONS_MAX` (20 000) and refuses beyond. |
| Door leaf rule | Judged on the nominal pitch (span / door count), so a single 0.60 m door and the 0.25 m wall-corner doors pass. |
| Leg depths | Engine constants (§4 rev 2.1 note); no `baseDepth` key. |
| Part axes | Length and width axes are fixed per `thicknessAxis` (X → length Y, width Z; Y → X, Z; Z → Y, X); `grainAlongLength: false` marks cross grain. CV3-10 normalises rows and must not assume length ≥ width. |
| Units | Envelope sizes are rounded to even 0.1 mm; every Part size is even, every centre an integer; an odd unit goes to the high-side gap. Line constants are refused when not exact even 0.1 mm values (review 9), never rounded. |
| Generator choice | Only BASE + OVEN_UNDER / DISHWASHER and TALL_APPLIANCE + OVEN_TALL / FRIDGE_INT change the generator; TALL_APPLIANCE without either is refused (`carcass-unsupported`). |
| Registry refusals | A well-known key on a template whose generator does not read it is refused (`option-not-applicable`), as are wrong shape (`option-shape`) and values (`option-value`). |
| Freeze extras | A line never returns to DRAFT (409 `CONFIG_LINE_PUBLISHED`, also the trigger); leaving DRAFT needs all six keys (422, also the trigger `config_lines_carcass_complete`); a DRAFT carcass change re-checks every live template (422). |
| Geometry rules | Feasibility checks bar and gola layouts; gola on wall units, the tall oven door and the fridge's upper fronts is push-to-open; END_PANEL reaches the floor and uses the carcass slot; a standalone module draws its plinth and a worktop stub; the tall oven niche starts 0.72 m above the carcass bottom; a door too low for an upright bar takes it across. |
| Data choices | Steps, default sizes, labels and colour hex values are the implementer's; `worktop` options are empty until 04 adds its entries and `worktop.*` keys (add-only, no new line); appliance slots name category slugs (`firin`, `bulasik-makinesi`, `buzdolabi`) that 02c resolves. |
| Catalogue | `TemplateCatalogEntry.lineCarcass` (all six keys) plus `lineCarcassKnown`; `ResolvableRevision.carcass` is a required `{moduleType, line} \| null`. |

**Code-review decisions:**
| Finding | Decision as implemented |
|---|---|
| 1 BLOCKING | The server catalogue reads `carcassDefaults`; parity e2e on a 0.30 m-plinth line with a config infeasible on both sides. |
| 2 | TALL fronts stack in two rows split at `wallUnitBottom`; `FRONT_MAX_H` 1.40 for every door and drawer front; doors per row by width; glass in the upper row only. |
| 3 | Integrated fridge: freezer below `fridgeSplit`, fridge up to the niche divider, storage door above; the split stays inside the niche (`niche`); registry range 500–1300 mm; `hinge` allowed. |
| 4 | No SINK or HOB slot; "Üst dolap (kısa)" 0.36 / shelves 0–1 and "Üst dolap" 0.54–0.90 / shelves 0–2; kör köşe shelves 0–1; 17 templates. |
| 5 | Tall heights 2.00–2.40, step 0.01, standards 2.17 / 2.35 (the fridge from 2.01, so its storage door stays ≥ 0.10 m); yan panel up to 2.40. Owner to be told. |
| 6 | L corner: door A laps over door B; gola rail on both legs; the B-leg horizontals band `widthA` with grain along Z. |
| 7 | Oven fronts end one gap under the oven shelf top. |
| 8 | Blind part = run depth 0.60; the pull-out rule for 03 is in §4. |
| 9 | Envelope containment for every Part (handles up to `HANDLE_OVERHANG_MAX` in front); `lineCarcassIssues` (exact even 0.1 mm, panelT/backT > 0, toeRecess < 0.60 − panelT) at write time and in the generators (`carcass-defaults`). |
| 10 | Write-time feasibility over every on-step size. |
| 11 | Template and revision writes check feasibility in their transaction with the line row FOR SHARE; the line PATCH takes it FOR UPDATE; soft-deleted templates are excluded from the DRAFT re-check. |
| 12 | Gola C profiles per drawer and at the tall split; the base front rail is left out above lowered fronts. |
| 13 | `lineCarcassKnown`: false when the reads did not return the line's carcass; the editor then leaves feasibility to the server and 02b draws the proxy. |
| 14 | Leg depths and the 1.2 m threshold recorded in §4. |
| 15 | One golden file per template (`carcass/__golden__/<seedKey>.txt`); per-template maxima pinned inside each budget test. |

## 15. Owner decision 2026-10-30 — dark finishes in unlit rooms
Dark finishes (e.g. `front.anthracite-matt`) rendering near-black in a room lit only by ambient light is the
intended look ("koyu ürünlerin karanlıkta koyu görünmesi normal"). Global ambient light and tone mapping stay
unchanged; no follow-up task. The 02b review's handle metalness fix and the perf design's ceiling lamp stand.
