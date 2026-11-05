# CV3-02 — Independent architect review (spec rev 1)

Reviewer: independent architect sub-agent, 2026-10-30. Subject: `CV3-02-carcass-geometry.md` rev 1 on
`feature/cv3-01a` (HEAD 22fcbdd). Checked against the code, CV3-00 rev 3 (owner-approved, not reopened), CV3-01a and
CV3-01b rev 2.2.

## Verdict: APPROVE WITH CHANGES

The shape is right: a pure Part list as the single geometry/cut-list source, slot-merged meshes, procedural
materials, a proxy fallback, and a seed split from the engine. Two points must change before implementation starts,
because they are either frozen by 02c data (immutable revisions) or break live editor behaviour: the module
**envelope** (F1) and **shared materials** (F2). The rest are MAJOR/MINOR amendments that fit in a rev 2.

Answers to the open points: (1) keep option keys, no payload v2, but with a typed registry, a feasibility check and
golden Part-list snapshots (F3); (2) drop the dev route; use a dev-seeded design through the normal editor route (F8);
(3) bi-fold for the L corner, single door plus blind panel for the blind corner, with a `blindSide` key (F6).

---

## F1 — BLOCKING: the module envelope (what w/h/d mean) is undefined and contradicts the plan

Evidence
- CV3-00 §4.3 (`CV3-00-custom-furniture-plan.md:175`): "Base modules stay the hosts. **Their top is at worktop
  height**; CV2-08 guests and CV2-09 recess guests bind to the module under them." Guests sit on the item box top
  (`itemDims.ts:1-6`, "surface support falls back to the box top"), and `mutfak-modulu` is already a recess host
  (`migrations/20261030120100_cv3_kitchen_module_leaf/migration.sql:55`: `carries_items true, accepts_recessed true`).
- Spec §9 table freezes base heights at **0.72**, i.e. carcass only. A sink or hob would then sit at 0.72 and the run
  worktop of 04 (0.82–0.90) would bury it. Wall units hang at 1.45 (`mountRules.ts:141`), which only makes sense with
  a worktop top near 0.86–0.90.
- Spec §3 says `partsBounds(parts)` must equal the resolved w/h/d, yet: a standalone floor module "gets its own
  PLINTH parts" (outside 0.72?), handles are 0.03 proud of the front, FILLER is "one front-slot panel" (0.018 deep
  against d 0.58/0.33), and BASE_CORNER_L / WALL_CORNER are "0.90 × 0.90" / "0.60 × 0.60" footprints while the
  revision has only width and **depth 0.58/0.33**.
- CV3-01a run schema has a per-run `plinth.height 0.05–0.2` (`CV3-01a-contracts.md:142`), while the line has a
  `plinthH`; the spec does not say which wins or whether a run's plinth changes a module's box.

Why blocking: 02c writes immutable revisions and placed configs store `config.height`; correcting the envelope later
means new revisions plus migrating every placed config.

Change (add a §3.1 "Envelope contract" and an ADR line):
1. The item box is the module's whole envelope, origin bottom-centre at floor (or at the wall-unit bottom), +Z front
   (matches `wallMount.ts:38` and `ItemOutline`).
2. **Floor modules (BASE*, TALL*, floor FILLER/END_PANEL):** box height = `plinthH + carcass + worktopT` for the
   BASE family (Renoda: 0.10 + 0.72 + 0.04 = 0.86) and `plinthH + carcass` for TALL. The plinth zone and the worktop
   zone are always reserved inside the box; `inRun` only decides who draws them (module when standalone, the run in
   04). This keeps guests at the real worktop top with no engine change, and a module's box does not change when it
   joins a run.
3. `plinthH`/`worktopT` come from the line (frozen, see F4). Note for 04: a run `plinth.height` that differs from the
   line's must be refused or removed from the 04 contract; flag it to the 03/04 spec now.
4. **Depth:** d = carcass depth + front thickness (no depth gap). HANDLE parts are excluded from `partsBounds`; the
   maximum overhang (≤ 0.035) is a named constant. FILLER draws a front strip plus a return/batten so its bounds
   match, or FILLER is explicitly exempt with a documented rule.
5. **Corner types:** `width` = leg A and `depth` = leg B (footprint), with the carcass depth of each leg from the
   line (`0.58 − frontT`, a single-value declared option such as `legDepth` if it must be per template). State which
   faces are the backs (−Z and −X) so 03 `resolveCorner` can rely on it.
6. Restate the §9 heights in envelope terms (base 0.86, tall 2.10–2.20 including the plinth, and check that the tall
   top lines up with `wallUnitBottom + wall height`: 1.45 + 0.72 = 2.17).

## F2 — BLOCKING: "materials shared per key, never cloned" breaks item fade and recess masks

Evidence
- Fade mutates the material itself every frame: `PlacedItemMesh.tsx:1232-1239` → `shellFade.ts:50-59` sets
  `material.opacity`, `transparent` and `depthWrite`. Wall units are WALL-anchored, so they fade with their wall. With one
  `MeshStandardMaterial` per key, fading one wall's units fades every module with the same key on every wall
  (base fronts too), and the per-item writes fight each frame.
- Recess masks bind per-instance uniforms into the material: `recessMaterials.ts:151-170` (`hookMaterial`, a
  module-level `WeakSet`, so the first host's uniforms stay on the material for good), and `installRecessMasks`
  states "`root`'s materials must already be per-instance clones" (`recessMaterials.ts:271-275`). With a shared
  `carcass.white`, a sink on one BASE_SINK would cut holes in every white carcass. This is reachable in 02, because
  the module leaf already accepts recess guests (F1 evidence).
- §7 "recess masks apply to the carcass slot mesh" is also the wrong target: the band test is world-space, so the
  mask should cover the whole module group, and the surface that really needs the cut is the worktop (04).

Change
1. Share **textures** per key (the `surfaceMaps` cache) and create **per-instance materials** (≤ 4 per module). Three
   shares compiled programs by cache key, so this adds no draw calls and no shader compiles, only small JS objects.
   Dispose them with the instance; never dispose shared textures.
2. `useRecessMasks(group, cutouts, { pick: 'band' })` on the ConfiguredItemMesh group (all slots), like `Model`.
3. Record for 04: a run-wide worktop mesh spans several hosts, and the mask state is per target with
   `RECESS_MAX_CUTOUTS = 4` (`recessPlacement.ts:31`). Either build the worktop as per-host segments inside each host
   group (masks stay per host), or give the run worktop a merged cutout state with a raised cap. Decide this in 04, but
   02 must not assume the carcass mesh is the cut target.
4. Tests: fading one wall unit leaves another unit's material opacity at 1; arming a recess on one host leaves the
   materials of another host with the same key unhooked.

## F3 — MAJOR: option keys need a typed registry, a feasibility check and a geometry compatibility contract (open point 1)

Evidence: `resolveConfig` validates each option on its own (`config.ts:90-103`); `parsePayload` only checks that the
**default** config resolves (`config-lines.service.ts:514-519`). The §9 data allows unbuildable combinations:
"Alt dolap 0.30–1.20, doors 1/2" gives a 1.20 single door or a 0.30 double door (0.14 leaves); "shelves 0–5" or
"drawers 4" in a 0.36 wall unit; a `doors` key declared as strings `['1','2']` by an admin would be silently ignored
("unknown keys are carried but ignored").

Change (no payload v2; option keys are the right home for user choices, and template constants can be single-value
declared options):
1. `carcass/options.ts`: a `WELL_KNOWN_OPTIONS` registry (key → type, allowed range, which module types read it).
   `configRevisionPayloadIssues` (write-time only, so read-by-version is untouched) refuses a well-known key with the
   wrong type or out-of-range values.
2. `carcassFeasibility(moduleType, config, payload, line)` → issues (single door ≤ 0.60 and ≥ 0.25, double door
   leaves ≥ 0.25, min drawer front height, min shelf pitch, niche fits). Use it (a) at revision write for **every
   standard size × every declared value** and (b) as a new `ConfigRejectionReason` `'infeasible'` in the resolve
   chain. Adding the reason now is free because no configured item exists anywhere yet. Alternatively derive
   `doors` from width (`auto`), but the check is still needed for drawers and shelves.
3. **Compatibility contract:** geometry is code, while revisions are immutable and quotes freeze "resolved template
   revisions". Add golden Part-list snapshots for every Renoda template at its standard sizes and default plus extreme
   options. A generator change that alters an existing (revision, config) Part list must fail the test and ship as a
   new well-known key or a new revision, never as a silent change. 07's rate card (`perDrawer·n`, `perM2Front`) must
   count from `carcassParts`, not re-parse options, so the interpretation lives in one place.
4. Rename the blind corner's side key: `hinge` (door hinge side) and `blindSide` (which end runs under the
   perpendicular run) are different facts.

## F4 — MAJOR: line `carcassDefaults` are freely mutable, so stored designs change shape

Evidence: `updateLine` replaces `carcassDefaults` whenever they differ (`config-lines.service.ts:348-355`), with no
"add or hide only" rule like the options have (`configTemplates.ts:245-261`). After 02, `panelT`, `plinthH` and
`worktopT` drive every part, the box envelope (F1) and later the cut list and the quote. §6 also fills missing keys
from code constants, so a constants change re-shapes stored designs too.

Change: write-time rule (02a or 02c): once a line has left DRAFT, `carcassDefaults` are immutable (409
`CONFIG_CARCASS_FROZEN`). The seed writes all six keys explicitly for the Renoda line, so code constants only fill
gaps for future lines, and those constants are pinned by the F3 snapshots.

## F5 — MAJOR: the template set does not fit the module-type contracts

Evidence and changes
- `CONFIG_MODULE_ANCHOR` maps FILLER and END_PANEL to **FLOOR** (`configTemplates.ts:42-54`), but §9 gives "Dolgu"
  depth 0.33 and heights 0.72/0.90, and "Yan panel" depth 0.33–0.60. Wall-unit fillers and end panels would stand on
  the floor. Change: seed FILLER/END_PANEL for floor envelopes only (base and tall heights, depth 0.58). Wall-unit end
  panels are run parts in the plan (CV3-00 §5.1 "Run parts: plinth, cornice, **end panels**", line 202). Wall fillers
  either wait for 04 or get an additive `WALL_FILLER` type now, before any data exists.
- "Bulaşık kapağı" as **FILLER** with a DISHWASHER slot overloads FILLER, which 03 auto-suggests for gaps (`RUN_GAP`,
  `layoutRun`). Change: model it as BASE + slot DISHWASHER and pick generators by **(moduleType, first slot kind)**:
  BASE+DISHWASHER = integrated front panel only, no carcass; BASE+OVEN_UNDER = 0.60 open niche plus an optional
  drawer below. The §3 generator list currently has no slot-driven niche for BASE ("Fırın altı").
- TALL_APPLIANCE: "fridge from params" is undefined. Use per-SlotKind niche constants (oven 0.60, micro 0.38,
  integrated fridge 1.78), or a single-value declared option (`nicheH`) so the value is frozen in the revision. An
  integrated fridge is **covered by fronts** (door-on-door), not an empty niche; only oven and micro niches stay open.

## F6 — MAJOR: the Part record is not yet a sound cut-list source

Evidence: §3 `size: [w,h,d]` "panel thickness on the thin axis", `grain: 'H'|'V'`, and `edge {front, top, bottom,
sides}` are in module axes. That is ambiguous for panels whose thin axis is X or Z (side panels, END_PANEL, the
second-leg doors of an L corner, a 0.03 filler next to an 0.018 front). Floats rounded to 0.1 mm do not guarantee
that leaves and gaps add up to the module width.

Change
1. Add `thicknessAxis: 'x'|'y'|'z'` and define `grain` along the panel's **length** axis, with edges named in panel
   terms (L1/L2/W1/W2) so a cut list needs no geometry inference.
2. Keep Part sizes and positions as **integers of 0.1 mm** (convert to metres only in `partsToMeshData`), and
   distribute the remainder to the last leaf/drawer so sums are exact. Then `partsBounds` equality is exact, not
   epsilon-based.
3. Key ordering rule: indices run left→right and bottom→top, and keys do not depend on width, so cut-list rows are
   stable across resizes.
4. HANDLE is hardware: give it `kind: 'panel' | 'hardware'` (or exclude it by role) so cut lists and bounds skip it.
   Reserve `visible: false` parts (drawer boxes, backs of niches) now, even if 02 emits none, so 10 does not need a
   new shape.
5. Open point 3: v1 = bi-fold door pair for BASE_CORNER_L (90 × 90, symmetric, so all four corners work by rotation)
   and single door plus blind panel for BASE_CORNER_BLIND (door 0.45–0.60, blind part 0.55–0.60), with `blindSide`
   (F3.4).

## F7 — MAJOR: seed CLI design

Evidence: `Product.sku` is the vendor's stock code, unique only "among live products (enforced in the service)" with a
plain `@@index([vendorId, sku])` (`schema.prisma:613-614, 683`), used by CSV imports (`vendor-imports.service.ts`)
and shown in vendor/admin views. `createTemplate` does not accept `sku` and is not idempotent (`service.ts:371-414`).
The bootstrap CLI uses a raw `PrismaClient`, an `--expect-database` guard, and a compiled entry `node dist/...` for
the server (`src/bootstrap/cli.ts:7-44`), while `ConfigLinesService` needs Prisma, Audit and Config providers.

Change
1. Store the seed key on the template, not the vendor-facing sku: an additive nullable `seed_key` on
   `product_config_templates` with `UNIQUE (line_id, seed_key)` (forward-only, `lock_timeout`). The unique index
   makes a concurrent double run fail instead of duplicating. If a migration is unwanted, at least take a
   `pg_advisory_xact_lock` and look up by `(ownerVendorId, sku, configTemplate.lineId)`.
2. Run inside `NestFactory.createApplicationContext` (a small `SeedModule`) so the service, audit and triggers are the
   real ones. Ship a compiled entry (`node dist/config-lines/seed/cli.js --expect-database keyif`), bundle the JSON
   (import with `resolveJsonModule` or nest-cli `assets`), and keep `pnpm ... config-line:seed` as the local wrapper.
3. The actor must be an active ADMIN user (refuse otherwise). Check preconditions up front: plans bootstrapped, the
   `mutfak-modulu` leaf present, the appliance slugs present (verified: `firin`, `buzdolabi`, `bulasik-makinesi`,
   `mikrodalga` exist in `migrations/20261013150000_capture_categories` and `catalog-v2-tree.json`).
4. Diff semantics: options are add/hide only (reuse `configLineOptionsChangeIssues` and fail on a frozen-field change,
   never work around it); carcass defaults follow F4; a payload compares by stable JSON **after** slug→id resolution;
   a default-size change goes through `createRevision` with `baseRev`; templates missing from the JSON are reported,
   never deleted. Dry run prints the planned writes as JSON.
5. `--activate` is a separate, explicit step; record on live that an ACTIVE line exposes `/config-lines/:id/options`
   and revisions flag-independently (harmless data, but say so in the runbook).

## F8 — MAJOR: the phone gate as written cannot pass reliably, and the dev route is not reachable from the app

Evidence
- WebKit throttles `requestAnimationFrame` to about 30 Hz in iOS Low Power Mode, and `PerfMeter` counts rAF
  callbacks (`PerfMeter.tsx:1-5`). "p10 ≥ 30 fps" in Low Power Mode therefore asks the cap itself to be the floor, and
  normal jitter fails it. Confirm on the device with an empty room first.
- `PERF_WINDOW_SEC = 20` (`PerfMeter.tsx:9`) against "over 60 s".
- The mobile dev build opens `${web}/editor/:designId?perf=1` (`apps/mobile/src/editor/bridge.ts:78-86`). A
  `/dev/perf-kitchen` route needs app changes, measures a path with no API, catalogue or memo, and adds a
  "production-excluded" build rule to maintain.

Change (open point 2)
1. Put the fixture in data: the dev seed (`prisma/seed.ts`, after the line seed with `--activate` locally) creates a
   "Perf – U mutfak" design with 25 configured modules. The owner opens it through the normal editor URL in the
   WebView and in Safari. Keep the jsdom/R3F smoke on the same fixture JSON.
2. Gate: in Low Power Mode, p50 ≥ 29 and p10 ≥ 25 (holds the 30 Hz cap); in normal mode, p10 ≥ 45. Take three
   consecutive 20 s reports while orbiting. Record `renderer.info.render.calls` and triangles next to the fps
   (extend the PerfBadge, not the bridge protocol).
3. Shadow draws count too: about 100 meshes × the sun pass. Set `castShadow=false` on the handle slot (tiny, about 25%
   fewer shadow draws).

## F9 — MINOR: memo fix and rebuild keys

- `Viewport` returns early (`Viewport.tsx:110`) before the `scene.items.map` (`:145-146`), so a hook per item is not
  possible there. Use a `useRef(new WeakMap<PlacedItemConfig, {product, effective}>)` keyed by **config object
  identity** (store updates keep identity unless changed), or move `effectiveProduct` into `PlacedItemMesh` and memoise
  there. No hashing is needed.
- Split the keys: geometry = dims + options + handle style + line carcass + `inRun`; materials = finish ids. A colour
  change must not rebuild geometry. `TemplateCatalogEntry` has no `contentVersion` (`templateCatalog.ts:29-39`); key
  on the `lineOptions`/`lineCarcass` object identity or add the version.
- Render rule: use the **pinned** revision with `allowedFinishIds(..., { includeHidden: true })`, and ignore
  `available` or staleness (those are validation warnings). Otherwise a stored item with a hidden finish or on a
  retired revision drops to the proxy.

## F10 — MINOR: material keys and slots

- §5 lists `handle.steel`/`handle.black`, while §9 uses `handle.bar-steel`, `handle.knob-steel`, `handle.gola` and
  derives the style from the prefix. Use one list. Since `materialKey` is immutable per entry, style plus colour in one
  key is acceptable but must be consistent.
- Glass as a `frontFinish` entry lets users pick glass for any front. Make `glass.clear` a renderer key selected by
  the `glass` option (or a hidden catalogue entry), and draw glass doors as a frame (front slot) plus a pane in its
  own `glass` slot (transparent sorting, no shadow). WALL keeps ≤ 4 slots because it has no plinth.
- Drop the separate `plinth` slot: a standalone plinth uses the carcass material (≤ 3 draws), and run plinths are run
  parts in 04.
- `surfaceMaps` makes two 1024² canvases per key (`surfaceTextures.ts:17, 617-637`, about 10 MB of GPU memory with
  mips). Flat paint and gloss keys need no textures (colour plus roughness). Use 512² for wood keys.

## F11 — MINOR: split, order and test gaps

- 02b's fixture uses 02c's line data, and the web cannot import from `apps/api`. Move the frozen
  `renoda-standard-line.v1.json` into a shared package in **02a** (for example `packages/scene-engine/src/carcass/
  data/`). Engine budgets and snapshots, the web fixture and the API seed then read one file. Order: 02a → 02c → 02b.
- Budget test: enumerate the **full declared option cross-product** per template × {min, standards, max} ×
  {standalone, inRun}. Triangle count is not monotonic in "max options" (gola vs bar, glass frames). Assert ≤ 4
  non-empty slot meshes and no empty `MeshData`. ≤ 600 triangles is realistic: unshared boxes cost 12 triangles, and
  the worst case (TALL_APPLIANCE with niche, shelves, doors, handles) is about 20–25 boxes, about 300 triangles.
- Missing tests: F2 isolation (fade, recess); `renderer.info.memory.geometries` returns to baseline after unmount and
  after 10 config changes; proxy fallback for a DRAFT line, an unknown revision and a hidden finish; seed concurrency
  (two parallel `--apply` runs give one set); F3 feasibility over the seed data; F6 exact sums at every standard
  width.
