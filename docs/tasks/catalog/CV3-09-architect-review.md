# CV3-09 — independent architect review

Reviewed: `docs/tasks/catalog/CV3-09-storage-systems.md` (spec rev 2 on `docs/cv3-09-spec`), 2026-11-16.
Checked against the code on `origin/main` (599492f6: `packages/scene-schema`, `packages/scene-engine`, `apps/api`
incl. Prisma migrations and `body-parsers.ts`) and `origin/feature/cv3-01a` (`rateCard.ts`, `runs/plan.ts`,
`runs/referencePrice.ts`, `apps/web/src/editor/**`). AGENTS.md workflow: this is the independent review required
before 09a starts.

**Verdict: APPROVE WITH CHANGES.** The architecture holds: storage as run members, `config.interior` as the only
scene change, payload v2 only for storage templates, open state as view state with an import guard, deterministic
fill with fixed caps. Nothing contradicts CV3-00 or CV3-CD-00 beyond what the spec already declares (module type
names, Q7; capability `v3` taken from wall treatments, A3). The findings below are about code facts the spec got
wrong or left open. 1 BLOCKER, 9 MAJOR, 12 MINOR. BLOCKER and MAJOR changes are applied in the spec (its
"Rev 2 — architect review changes" section); MINOR ones are left to the part implementers unless noted.

## Findings

### R1 — BLOCKER — rate card breaks when the enum grows (Zod 4 records are exhaustive)
- **Where:** spec §3.6 last row, §12 09a ("narrow the refine … if `rateCard.ts` is on `main` by then, else note it
  for 09j"); `origin/feature/cv3-01a:packages/scene-schema/src/rateCard.ts:56,72`.
- **What:** `modules: z.record(ConfigModuleTypeSchema, RateModuleSchema)`. The repo is on Zod 4.6, where a record
  keyed by an enum is **exhaustive**: parsing fails for any missing key, independent of the `.refine` the spec
  wants to narrow. `RENODA_REFERENCE_CARD_V1` is parsed at module import, so the kitchen estimate (and every module
  that imports `rateCard.ts`) throws as soon as the five storage values exist. The inferred TS type also demands
  all keys, so the card literal stops compiling. Because `rateCard.ts` lives only on `feature/cv3-01a`, landing
  09a on `main` first makes the cv3-01a merge break; deferring to 09j is too late.
- **Required change:** add `KitchenModuleTypeSchema` / `KITCHEN_MODULE_TYPES` (the eleven current values) in 09a;
  `RateCardV1Schema.modules` becomes `z.record(KitchenModuleTypeSchema, …)` and the refine iterates kitchen types.
  09a starts only after `feature/cv3-01a` is on `main` and makes this change in the same commit as the enum, with a
  test that parses `RENODA_REFERENCE_CARD_V1` after the enum grows. 09a also greps for every other
  `z.record(ConfigModuleTypeSchema` and `Record<ConfigModuleType` at that time.

### R2 — MAJOR — 09a does not compile as scoped
- **Where:** §12 09a "Files" and "Done when … tests pass untouched"; `scene-engine/src/carcass/options.ts:68`
  (`carcassVariantOf` is an exhaustive `switch` with no `default`), `CONFIG_MODULE_ANCHOR` (exhaustive `Record`),
  `apps/api/src/config-lines/config-lines.dto.ts` (`CONFIG_MODULE_TYPES` drives the admin DTO and Swagger enum),
  `runs/plan.ts` on cv3-01a (switch over module types).
- **What:** growing the enum is a type change across scene-engine, API and (after the merge) the kitchen planner.
  09a lists only scene-schema, Prisma and env files.
- **Required change:** 09a adds the storage cases to `carcassVariantOf` returning `null` (no generator yet; the
  feasibility check already refuses a template without a generator), the five `FLOOR` anchors, and keeps the admin
  API refusing storage module types until 09f (`config-lines` write path: 400 for a storage type while the
  generator is absent). Files list extended; "Done when" says "existing tests pass" (not "untouched files").

### R3 — MAJOR — flag and capability gating is not registry-driven; storage without `interior` escapes both
- **Where:** §3.5, §6 "Capability guard and flag guard through the registry"; `apps/api/src/rooms/designs.service.ts`
  (`assertFeatures` runs one explicit check per capability from `SCENE_FEATURE_CHECKS`; `features()` feeds
  `DesignDetail.features`, which is how the web learns flags).
- **What:** adding `SCENE_CAPABILITY_FLAGS['custom-furniture-v3']` does nothing on its own on the server; a
  `SCENE_FEATURE_CHECKS` entry and an `assertCustomStorage` method are needed. The capability is keyed on
  `config.interior`, but filler/end-panel members never carry one and the engine accepts an absent interior, so a
  crafted save can place storage templates with `CUSTOM_STORAGE_ENABLED` off and only `v1` declared. The web flag
  "plumbing" is `DesignDetail.features.customStorage`, not an env reader.
- **Required change:** server check `assertCustomStorage`: a new or changed item whose template's module type is a
  storage type (needs the template map, like `assertCustomFurniture`), or a new/changed `interior`, needs
  `CUSTOM_STORAGE_ENABLED` (422 `FEATURE_DISABLED {feature: 'custom-furniture-v3'}`); unchanged stored content
  stays saveable. `features.customStorage` added to `DesignDetail`; the web reads it there. Both in 09a. API tests:
  flag off + storage filler only → 422.

### R4 — MAJOR — DB trigger `config_template_consistency` hard-codes `mutfak-modulu`
- **Where:** §6 migration bullet; `apps/api/prisma/migrations/20261030120000_cv3_config_templates/migration.sql`
  lines 177–210 and `20261030130000_cv3_reserved_guards` (`config_module_category_guard`).
- **What:** the spec extends only the category guard. `config_template_consistency` raises
  `config_template_category` for any template product not filed under `mutfak-modulu` and
  `config_module_category_exclusive` for the leaf, so no storage template can be inserted. The rule "category
  = leaf of the line's kind" is also not expressible in the current function (it does not read the line kind).
- **Required change:** 09f replaces both functions (`CREATE OR REPLACE`) with the two reserved slugs and the
  kind→leaf mapping (`KITCHEN → mutfak-modulu`, `STORAGE → dolap-modulu`), keeps the constraint names, and adds
  migration-chain tests for both leaves and both refusal directions. The 21 TS uses of
  `CONFIG_MODULE_CATEGORY_SLUG` are audited (list in the 09f report).

### R5 — MAJOR — design body limit: the interior budget does not fit
- **Where:** §3.2 "Size bound", §15 A12 ("≤ 120 kB worst case, to be checked in 09f");
  `apps/api/src/body-parsers.ts` (`DESIGN_BODY_LIMIT` = 192 kB for the whole design body).
- **What:** 60 members × 4 kB = 240 kB exceeds the limit on its own; even the "2 kB typical" figure leaves 72 kB
  for room, items and everything else. A large walk-in design would hit 413 `PAYLOAD_TOO_LARGE` on autosave.
- **Required change:** cap zones per module at 24 (`STORAGE_ZONES_TOTAL_MAX`, still 6 bays × 4 zones or 3 × 8)
  and the serialised interior at 1.5 kB; a scene-schema test builds 60 worst-case members plus the largest
  existing scene fixture and asserts the body stays under `DESIGN_BODY_LIMIT − 32 kB`. Done in 09a, not 09f.

### R6 — MAJOR — tap-to-toggle cannot find the tapped front on a merged mesh
- **Where:** §7.4 Controls ("hit part → `Part.group`"), §7.3 closed representation.
- **What:** a closed item is one merged mesh per slot; a raycast hit gives a `faceIndex` on that mesh, not a
  part. Nothing in the spec maps a face back to a Part.
- **Required change:** `partsToMeshData` also returns, per slot, the triangle ranges of each part (`partRanges:
  {key, start, count}[]`, sorted); the web resolves `faceIndex` → part key → `Part.group`. Tested in the engine
  (ranges cover the index buffer exactly) and in the R3F smoke. Added to 09b (engine) and 09g (web).

### R7 — MAJOR — `planStorage` relies on the kitchen planner that is only on cv3-01a
- **Where:** §4.11 ("free span … as the kitchen planner"), §12 ("09a–09e need only `main`"), Q10;
  `origin/feature/cv3-01a:packages/scene-engine/src/runs/plan.ts` (not on `main`).
- **What:** 09d would either duplicate the free-span logic or depend on the branch being merged.
- **Required change:** 09d depends on `feature/cv3-01a` being on `main` and reuses its span helpers (exported,
  not copied). Given R1 the whole engine track starts after that merge anyway; §12 and Q10 updated.

### R8 — MAJOR — 09b is too large for one implementation agent
- **Where:** §12 09b.
- **What:** builder move with byte-identical goldens, `resolveInterior` + `fitInterior` with five rejection
  reasons, registry, Part format change, mesh filter, and the full `storage` generator with four front styles,
  internal/external drawers, top box, filler and end panel, plus property tests and budgets.
- **Required change:** split into **09b1** (builder move, `storageInterior` resolution and fit, registry, Part
  format and `partsToMeshData` filter + part ranges; done when kitchen goldens are byte-identical and the interior
  property tests pass) and **09b2** (generators `storage`, filler, end panel, top box, front styles, drawers;
  goldens and budgets). 09c depends on 09b2.

### R9 — MAJOR — payload v2 plumbing is under-specified
- **Where:** §3.4; `configTemplates.ts` (`configRevisionPayloadSchemaFor` returns `typeof
  ConfigRevisionPayloadV1Schema | undefined`; `CONFIG_PAYLOAD_VERSION` is the single version the admin API
  writes).
- **What:** returning V2 changes the function's type for every caller (engine `resolveConfig`, API revisions
  read, web revision cache); the admin write path needs a per-module-type version, not the constant.
- **Required change:** `configRevisionPayloadSchemaFor` returns `ConfigRevisionPayloadAnySchema | undefined`
  (V1 | V2); add `configPayloadVersionFor(moduleType)` (2 for `STORAGE`, `STORAGE_SLIDING`, `STORAGE_CORNER`, else
  1) used by the admin write path; `CONFIG_PAYLOAD_VERSION` stays 1 and is documented as the kitchen version. A
  test asserts V2 with `interior` absent is refused at write time for storage types and a V1 kitchen payload is
  still byte-identical. In 09a.

### R10 — MAJOR — the storage run test must use the line kind, not member types
- **Where:** §4.6 "A run is a storage run when any known member has a storage module type".
- **What:** an empty run or a run whose templates are not loaded would derive a worktop; worktop and cornice
  derivation already reads the line (`entry.lineOptions`). `ConfigLine.kind` (`KITCHEN`/`STORAGE`) exists in
  Prisma and in `CONFIG_LINE_KINDS`.
- **Required change:** the run entry carries the line kind; "storage run" = line kind `STORAGE`, with the
  member-type test only as a fallback when no template is known (then: no derived parts at all, as for unknown
  members today). 09d test: empty storage run derives nothing.

### R11 — MINOR — ceiling helper name
§4.7 points at `headroom.ts` / `ceilingFit.ts`. `headroom.ts` holds only constants; the function is
`localCeilingOver(room, item, size)` in `ceilingFit.ts` (footprint minimum, slopes and steps included). Name it.

### R12 — MINOR — `partsToMeshData` filter semantics
`mesh.ts` skips `visible: false` parts unconditionally. The predicate must replace that test (default
`p => p.visible`) or drawer boxes can never be drawn in the open representation. State it in 09b1.

### R13 — MINOR — `front` default in the scene schema
`StorageZoneSchema.front.default('DOOR')` makes parse output differ from stored JSON. Change detection compares
parsed values on both sides so it is not a bug, but a required field is simpler, smaller to reason about and the
editor always writes it. Recommend required.

### R14 — MINOR — clash with the kitchen `hinge` and `glass` option keys
`WELL_KNOWN_OPTIONS` already has `hinge` (L/R) and `glass` (boolean). Storage templates must not declare them
(per-bay `hinge` in `interior` and `GLASS` fronts replace them); `CARCASS_VARIANT_OPTIONS` for storage variants
must exclude both so `wellKnownOptionIssues` refuses them.

### R15 — MINOR — `STORAGE_FRONT_BLOCKED` edge contact
Define overlap as strictly positive area (> 1 mm²) so a door beside a side wall or a filler (touching edge) does
not warn.

### R16 — MINOR — price sanity figure
Recomputing §7.7's hinged example from the proposed rates gives about 26–27 k TL excl. KDV (carcass 12.1 k,
bases 2 k, fronts ~6 k, shelves 1.6 k, rails 0.6 k, drawers 3.6 k, plinth 0.6 k, handles), not 24 k. 09j must
derive the expected values in the test from the rates, not copy the prose.

### R17 — MINOR — stale base
The spec cites `origin/main` 01436e08; `main` is at 599492f6. Rebase the spec branch before 09a.

### R18 — MINOR — 09f dependency
Seeding needs the generators (09c), not run integration (09d). 09f may follow 09c, in parallel with 09d.

### R19 — MINOR — 09g size
Rendering + open/close + fill + perf hooks is large. If it does not fit, split at the store boundary: 09g1
(`StorageItemMesh`, materials, raycast mapping, fill layer) and 09g2 (`storageView.store`, animation, toolbar,
reduced motion, I1–I3).

### R20 — MINOR — boot-time cross-flag rule has no precedent
No other flag pair is cross-validated in `env.schema.ts`. Keep it (cheap, safe) but test it and document it in
the env example; a runtime check in `assertCustomStorage` (R3) covers the case anyway.

### R21 — MINOR — `MaterialSlot` exhaustive maps on the web
Adding `metal` to `MaterialSlot` may hit exhaustive maps in `three/cabinetMaterials.ts` (cv3-01a). 09b1 greps
and adds the kitchen-side default (unused) in the same commit.

### R22 — MINOR — tests to add
§9 lacks: Zod-4 rate-card parse after enum growth (R1); flag-off storage-filler save → 422 (R3); body-size worst
case (R5); face→part mapping (R6); both DB triggers (R4); empty storage run (R10). Applied to §9 with the MAJOR
changes.

## Areas checked without findings
- Capability semantics (`v1` + `v3`), strict `PlacedItemConfigSchema`, stale-client behaviour for kitchen
  scenes, run limits (8 runs, 60 members), forward-only enum migration (`ADD VALUE` in its own migration).
- Open/close as view state: I1 import guard, static `STORAGE_FRONT_BLOCKED`, `useFrame` idle early-out,
  reduced motion, open-item cap on phones, fade applied to groups and fill.
- Fill: seeded per item and zone, device-independent caps, two instanced draws per item, scene cap evaluated on
  camera settle. Triangle math (160 × 12 + 24 × 28 ≈ 2.6 k) matches §10.
- Corners: `corners.ts` reads member width/depth, not `BASE_LEG_DEPTH`; the constant is read in
  `carcass/parts.ts` (`cornerL`, `BLIND_PART_W`) and `carcassDefaultsIssues` only, so the 09d leg-depth task is
  small.
- Out-of-scope items (AI assistant, deploy, beds) are not touched.

## Can 09a–09e start now?
Not today. Because of R1 (and R7 for 09d), the engine track starts once `feature/cv3-01a` is merged to `main`
(the merge another session is doing). After that, with the spec changes applied, 09a → 09b1 → 09b2 → 09c → 09d,
with 09e after 09b2, can start without further review.
