# CV2-10 — Skirting presets

ClickUp: `z8tj1hpght`. Status: spec only, independent architect APPROVE; implementation pending.
Source snapshot: 2026-10-27, HEAD `53de945080da545eee06c2c393709ee92a689b30`.
Owner authority: skirting remains a scene property and may use generated geometry;
background: `CV2-00-catalog-plan.md:249` (§5b-4). No code, assets, DB writes or commit in this task.

## 1. Verified current state

All references below describe the inspected source, not proposed symbols.

| Source | Current behaviour |
| --- | --- |
| `packages/scene-schema/src/index.ts:16`, `:225`, `:301` | SCHEMA_VERSION=1. Optional BaseboardSchema has required key/height, optional thickness; height 0.04–0.20 m, thickness 0.008–0.030 m, default render thickness 0.015 m. Absent baseboard means off. |
| `apps/web/src/editor/sheets/StyleSheets.tsx:200`, `:245` | WallTab already has All walls / individual wall selection. BaseboardSection ignores that target and offers one room-wide switch, plain-paint swatches and height/thickness sliders. |
| `apps/web/src/editor/editor.store.ts:1807`, `:1822`, `:1850`, `:2046` | setBaseboardMaterial uses commit; null removes the property. Height/thickness use transient drag then one history commit; redo restores whole scene. New enable defaults to 0.10 m high / 0.015 m thick. |
| `packages/scene-engine/src/extrude.ts:895`, `:903`, `:923`, `:945`, `:1007` | baseboardGeometry creates wall-indexed flat strips and reflex-corner posts. Sorted/clipped opening spans reaching sillHeight≤1e-6 cut strips. UV u is wall-local metres. Existing corner helper is described as a reflex right-angle box, not a general-angle profiled join. |
| `apps/web/src/editor/three/RoomShell.tsx:323`, `:813`, `:917`, `:1019`, `:384` | Geometry is memoised, rendered with key-derived colour and fixed roughness 0.7, plus shadow-only copies; geometries are disposed. Existing boards do not use material texture maps. |
| `apps/web/src/editor/materials.ts:1`, `:556`; `three/surfaceTextures.ts:17`, `:617` | Floor/wall looks are local procedural definitions. Existing surfaceMaps caches 1024² colour+bump textures with anisotropy 8; blindly adding a set per wall would be wasteful on mobile. materialByKey has a legacy fallback. |
| `apps/mobile/src/app/editor/[designId].tsx:39`, `:107`; `apps/mobile/src/editor/bridge.ts:70` | Native EditorWebView loads the hosted /editor/:designId page. Skirting editing/rendering comes from the same web UI, not a separate native mesh implementation. |
| `apps/web/src/editor/EditorPage.tsx:28`; `three/Viewport.tsx:90` | EditorPage uses Viewport, which mounts RoomShell. These are also the embedded mobile renderer. |
| `apps/api/src/rooms/designs.controller.ts:15`, `:22`, `:62`; `designs.service.ts:148`, `:179`, `:215`, `:315` | Save/check parse SceneDocumentSchema; save replaces stored scene, increments version and evaluates the owned room. No skirting capability or room-relative override check exists. |
| `packages/scene-engine/src/cost.ts:44`; `apps/api/src/rooms/designs.service.ts:323` | summarizeCost iterates scene.items; skirting has no price line. |
| `packages/scene-engine/src/extrude.test.ts:424`, `:488`, `:619`; `apps/web/src/editor/editor.store.test.ts:1335` | Existing tests cover flat boards, L-shaped rooms, door gaps, windows, thickness and undo. They do not establish new profile/material or native performance acceptance. |

## 2. Scope and defaults

Offer seven material presets: painted MDF, lacquered MDF, PVC, solid wood, laminate matching the
parquet, aluminium, and stone. Initial three profiles: **flat, chamfered, rounded**. Classic moulded
profiles, LED channels, flush mounting/shadow gaps, procurement and vendor products are deferred.
Height/thickness keep current bounds and units; changing material/profile preserves dimensions.
Presets describe appearance, not certified physical products or manufacturing specifications.

New enable defaults remain white painted MDF, flat, 10 cm × 15 mm. Preserve every legacy scene's
existing colour, flat geometry and dimensions until the user explicitly chooses a new setting.
Opening a panel, loading a scene or changing wall selection must not dirty or migrate the document.

Skirting follows only the room's boundary walls at the current base elevation y=0. It does not wrap
columns, internal partitions, raised-area risers, stairs or furniture. This keeps the existing scope;
raised-floor-aware skirting needs a separate geometry contract.

## 3. Additive scene contract and old writers

Keep SCHEMA_VERSION=1. The following fields/helpers are **proposed new**:

- Extend BaseboardSchema with optional `preset` enum:
  `mdf-painted | mdf-lacquered | pvc | solid-wood | laminate-match-floor | aluminium | stone`;
  optional `profile: flat | chamfered | rounded`; optional `wallOverrides` array (max256).
  No defaults materialised into parsed old payloads; absent arrays remain absent.
- Keep existing key/height/thickness fields exactly as accepted today. `key` remains a legacy colour
  fallback; it never becomes an arbitrary texture URL or a Product id. Missing preset/profile means
  the exact legacy material/flat path. Existing unknown legacy keys retain their existing fallback.
- Each override has required `wallIndex` (nonnegative integer), `wallRef:{start:Vec2,end:Vec2}`
  (finite, distinct oriented endpoints in room-local metres), `enabled:boolean`, and optional
  `settings:{key,height,thickness?,preset?,profile?}` using the same settings validation.
  Duplicate oriented wallRef (within the same 1e-6 m tolerance as resolution) is invalid;
  repeated wallIndex hints are allowed after reindex/orphan retention. At most one override may
  resolve to any current edge. Settings are allowed only when enabled=true.
  enabled=true without settings inherits the global default; settings is a complete style snapshot,
  not a recursive partial merge. Reject unknown new preset/profile values and invalid/NaN sizes.
- `resolveSkirtingWalls(room, baseboard)` is a new pure scene-engine helper shared by rendering and
  validation. It starts from wallsOf on the canonical CCW polygon, applies matching overrides and
  returns effective wall styles plus unresolved-override diagnostics. No catalogue queries.
- Resolve wallRef against one uniquely matching oriented edge, tolerance 1e-6 m; wallIndex is a hint,
  not authority. A cyclic vertex reindex can retain the same edge. A moved/split/deleted edge leaves
  an orphan override: preserve it, render the global default on that wall, and show a repair notice.
  Never silently attach it to a different wall with the old index. Normal API rooms are already
  canonicalised (`apps/api/src/rooms/rooms.service.ts:286`); do not reverse only the polygon while
  leaving opening indices unchanged in new helpers.
- If tolerance matching yields multiple candidate edges or multiple overrides for one edge, all
  conflicting overrides are unresolved: render defaults and report the conflict, never first/last wins.
- Add new WARNING `BASEBOARD_WALL_UNRESOLVED` to scene-engine IssueCode, with itemIds=[] and bounded
  details identifying the override. It does not block unrelated scene saves or room editing. Both
  server and editor use the same resolution. New overrides are authored from current actual edges;
  malformed shape/duplicates are schema errors, not warnings. Unmatched client coordinates cannot
  create geometry anywhere outside a boundary wall.

The max256 bound limits authored overrides, not supported polygon size: rooms with more walls still
render global defaults on every wall. Explain the override limit in the UI; do not truncate old data.
This is JSON scene persistence only: no Prisma/table migration, backfill, reseed or live rewrite.

Optional fields alone do not protect against an older Zod parser stripping them before save.
Add optional literal-true `skirtingPresetV1` to SaveDesignDto and CheckDesignDto and their explicit
web save/check requests. This is a request capability, not a stored scene field. In DesignsService,
before accepting full-scene replacement, if either stored or submitted baseboard contains any of
preset/profile/wallOverrides (including an empty array), require that capability; otherwise return
409 `SCENE_CAPABILITY_REQUIRED`, details capability=`skirting-presets-v1`, with no writes.
Capable explicit removal of the whole baseboard is valid. Legacy-only scenes remain writable without
the flag; GET remains readable. No server merge may resurrect a deliberately removed override.
Apply the guard to check as well, so an old client cannot preview a lossy replacement as valid.
Reuse an existing capability mechanism if another reviewed task introduces one before implementation;
retain the exact detection/removal rules above. Regenerate only additive OpenAPI/client changes.

## 4. Presets, texture source and licence

Use a small versioned built-in registry; propose `apps/web/src/editor/skirtingPresets.ts` plus a
dedicated renderer helper. Stable preset ids keep their visual meaning; future incompatible looks
use a new id/version rather than silently rewriting saved designs.

| Preset | Initial rendering contract |
| --- | --- |
| Painted MDF | Key-derived paint colour, roughness 0.65, metalness 0; no texture. |
| Lacquered MDF | Same colour choice, roughness 0.25, metalness 0; ordinary MeshStandardMaterial, no clearcoat pass. |
| PVC | Neutral white/selected paint colour, roughness 0.45, metalness 0; no texture. |
| Solid wood | Built-in oak tone, deterministic longitudinal grain, roughness 0.65. |
| Laminate match floor | Resolve current built-in wood floor palette/grain parameters; longitudinal grain, no copied plank joints. It follows floor changes dynamically, including undo. |
| Aluminium | Neutral silver, roughness 0.35, metalness 0.8; no environment-map fetch or extra lights. |
| Stone | One neutral stone palette with deterministic fine mottling, roughness 0.55; no displacement. |

Laminate matching means a visual approximation of a known wood preset, not a vendor SKU or exact
manufactured match. Non-wood/unknown floors use the built-in oak fallback with a localised notice.
Do not fetch or copy future CV2-03 vendor maps: their licensing/history belongs to that separate track.

**CC0 only for every new texture asset.** Initial delivery uses original deterministic generated
grain/stone maps, no third-party download. Record generator/version/seed, generated output hashes,
creator and an explicit CC0-1.0 declaration in a new skirting-specific asset provenance record;
generated does not by itself prove a CC0 grant. Existing procedural code is not relabelled wholesale.
If later using a third-party map, first record its original asset page, author, explicit CC0 grant,
retrieval date, source hash and modifications; CC-BY/NC/SA or unclear grants are inadmissible.
No website-wide assumption, asset hotlinks, runtime network fetches, vendor gallery reuse or user URLs.
No asset files are acquired/generated by this spec task.

## 5. Geometry, doors and polygon joins

Keep baseboardGeometry/baseboardStrips behaviour byte-for-byte equivalent for documents with none of
the new fields. Introduce a separate profiled path driven by resolved wall settings; do not change
room/door dimensions, floor polygons, collision boxes or furniture placement clearance.

- Extrude a bounded local cross-section along each visible run. Flat is rectangular; chamfer removes
  the top/front corner with bevel=min(0.003 m, thickness/3, height/4); rounded uses that radius with
  at most four arc segments. No bevel modifier, CSG, subdivision or imported GLB.
- Preserve existing sorted/clipped/merged opening subtraction at sillHeight≤1e-6, irrespective of
  door leaf open/closed state or opening type. No board/shadow bridges a doorway; open wall passages
  also cut. Ordinary raised windows do not cut. Retain the current floor-level threshold in this
  part; partial vertical notching around unusually low positive-sill windows is deferred.
- Cap every exposed run end and every transition to an off wall. Door-end UVs remain in wall metres
  without restarting grain at each cut. New styles do not create raycast/selectable furniture.
- Support valid simple concave and non-rectangular polygons, including diagonal walls and acute/
  obtuse/reflex corners. Use actual adjacent normals/bisectors, not a rectangle-only corner box.
  Limit join reach to 2×max adjacent thickness; beyond that use a bounded bevel/butt join.
  Clip new join faces to the room interior, handle short runs without inverted/zero-area triangles.
- Equal adjacent styles join continuously. Different profile/height/thickness/material styles meet
  with closed butt/transition caps and split material ownership at the corner bisector; no stretched
  grain, overlapping z-fighting faces or a filler bridging an off/cut wall. No join is emitted unless
  both visible runs reach the vertex. Preserve existing wall-fade ownership for visible and shadow
  geometry, including reflex corners; test both sides fading independently.

## 6. Editing, undo and mobile cost

Extend BaseboardSection within WallTab using its current all/individual wall target. Label the
skirting target explicitly so changing wall paint cannot be mistaken for changing skirting.
Controls: on/off, preset, profile, colour where relevant, height cm and thickness mm, plus
“Use room default” for one wall and explicit “Apply to all walls / clear overrides”.
Global default edits preserve complete per-wall style overrides; the explicit apply-all action clears
them in one transaction. Per-wall off writes enabled=false; on without settings inherits defaults.
Changing one wall snapshots its effective style and changes only the chosen field. Global off removes
baseboard and its overrides, exactly restorable by undo; enabling again uses the new defaults.
Expose orphan repair/reset with affected wall labels; never remap or drop them on panel open.

Each click/select/reset is one existing store commit; height/thickness drag is transient and produces
one undo entry on completion, including keyboard/pointer-cancel/lost-capture paths. No-op is no history
entry. Undo/redo/save/reload/duplicate preserve preset, dimensions, refs and overrides exactly. Room
updates must re-resolve current/past/future scenes consistently (`editor.store.ts:2077`); resolution
does not mutate persisted settings. Accessible TR/EN labels, keyboard controls and ≥44 px touch targets.

The same controls/renderer ship inside native WebView; no new native bridge messages or second mesh
implementation. Retain the legacy flat material path and wall fade/shadow behaviour.

Mobile budgets for the **new** path (acceptance limits, not measured results):

- ≤40 triangles per straight run, ≤48 per join; one merged visible geometry per enabled wall/style
  plus bounded joins, shadow copies using the same geometry. No mesh per bevel segment/frame.
- Share immutable preset descriptors and map caches, not mutable fading material instances. Existing
  RoomShell changes opacity per wall/corner fade owner: each owner gets its own material instance
  (or an explicitly tested per-object shader fade), so hiding one wall never hides its neighbours.
  Wood/laminate reuse neutral grain maps tinted by material colour; palette changes allocate no map.
  Never create one 1024² map set per wall.
  New maps ≤256² RGBA each, at most two maps per textured preset, anisotropy≤2; total added resident
  skirting textures including mipmaps ≤4 MiB. Solids require no maps; no new shadow map or light.
- The reference-counted map cache disposes unused generated textures; each fade/mesh owner disposes
  its own materials and geometry, never shared maps. Clear references on design/unmount; repeated
  switching must plateau, not leak GPU resources.
- Geometry updates only for room/cuts/effective geometry changes, not colour-only changes or camera
  frames. Slider preview at most once per animation frame. Test 12-wall concave room, 8 floor cuts,
  all three profiles, worst material mix, and a 256-override stress fixture separately.
- Record before/after triangles, draw calls (including shadow passes), texture memory and frame-time
  p50/p95 during a fixed 30-second orbit/walkthrough on one real Android WebView and one iOS WKWebView.
  After warmup, p95 regression must be ≤10% against the same room with legacy flat boards, or optimise
  before release. Desktop/mobile emulation cannot certify native performance; identify device/build.

## 7. Cost and API behaviour

No vendor price, m²/m quote or cost line is created. Skirting remains excluded from summarizeCost,
itemCount, placement quotas, product PLACE events and inquiry recipient snapshots. CostSheet should
state “Skirting cost excluded” when enabled, with TR/EN wording; this prevents “no line” implying free.
No estimated procurement length/price in this part. A later priced trim feature needs explicit units,
labour/waste policy and commercial identity review.

Schema limits apply in API save/check; room-relative resolution/warnings belong in validateScene,
using shared resolveSkirtingWalls. GET remains readable after room edits. Invalid schema/capability
rejection precedes scene/version/counter writes. Ownership and baseVersion conflict behaviour remain.
Coordinate any future rooms/API patch with the active surface agents; this spec owns no surface,
Prisma, catalog-manifest or worker change and makes no live data alteration.

## 8. Small reviewable delivery parts and acceptance

Each part needs its own implementation scope/review/validation record before code work. New helper,
file and capability names above are proposals; existing source references are in §1.

| Part | Ownership and acceptance gate |
| --- | --- |
| 10a — schema, resolver, save safety | scene-schema index/tests; new scene-engine skirting resolver/tests and validation.ts; coordinated rooms/designs.controller.ts and designs.service.ts changes; web editor.api.ts capability plumbing; generated api-client. Old parsed fixtures have identical shape; optional fields not injected; invalid/duplicate overrides rejected; actual old-parser→save loss refused; capable removal works; no DB migration. No feature authoring enabled yet. |
| 10b — profiles, materials, CC0 | scene-engine extrude.ts/extrude.test.ts and new profiled geometry helper if needed; web skirting registry/renderer helper and RoomShell.tsx; dedicated new skirting provenance record. Geometry/UV/door/corner tests, licence records and GPU/resource limits before UI activation. Legacy numerical geometry fixtures remain unchanged. |
| 10c — per-wall editor and release | editor.store.ts/tests, sheets/StyleSheets.tsx/tests, issues.ts localisation, sheets/CostSheet.tsx, TR/EN locales and scoped e2e. Whole/per-wall actions, one-entry drag undo, reset, orphan notice, save/reload/duplicate, cost exclusion; real Android+iOS checks/performance and independent web/mobile review. Native host source changes only if a verified embedding issue requires a separate reviewed patch. |

10a must deploy before 10c can persist new fields; 10b+10c consumers must ship together before users
can create them. Keep rollout closed until API guard, save/check plumbing, renderer and UI agree.

Required tests beyond existing coverage:

1. Legacy no-board, coloured flat board and missing-thickness fixtures: identical load/render/undo/
   save; new fields absent, SCHEMA_VERSION unchanged. Unknown legacy key retains old fallback.
2. All seven presets × three profiles at min/default/max dimensions; deterministic grain, CC0
   manifest, laminate follows wood floor+undo and warns/falls back for nonwood/unknown floor.
3. Mid-wall/flush-corner/wide/overlapping cut spans, open passage, raised window; no triangles/shadow
   inside floor-level gaps. Rectangle, L-shape, diagonal convex/reflex, acute/short-edge fixtures;
   winding/normals/caps/UVs, different-style joins, off-wall joins and independent wall fades.
4. Override inheritance/snapshot/reset, invalid refs, cyclic edge reindex followed by a new edit on
   another wall, stale duplicate index hints, ambiguous edge matches, resize/split/delete wall,
   orphan retention and warnings, unchanged other walls; no silent style reassignment.
5. Real old Zod parser strips new fields; server refuses its save/check at the current baseVersion.
   Capability-enabled removal is allowed; no product/cost/counter side effects. HTTP owner isolation,
   stale-version behaviour, duplicate preservation and bounded malformed-payload errors.
6. Actual WebGL images for grain/profile/door cut with a negative control that fails if the new path
   is disabled; equal-preset walls fading independently, separate corner fade ownership,
   undo/resource plateau and native budgets above. SVG floor-plan remains wall/room
   geometry with no new skirting furniture/selectable shape; do not claim export parity untested.

Run focused schema/engine/store/UI/API tests and relevant typecheck/lint/OpenAPI checks for actual
changes. Inspect any integration runner first; isolated catalogue e2e resources only. Record exact
results and native/manual limits, not just screenshots or mocked renderer passes. This spec-writing
task performed read-only source inspection; no application tests or runtime checks are claimed.

Independent architect review (2026-10-27) approved after clarifying oriented-edge identity with stale
index hints and separate mutable material ownership per fade group. Review was read-only; source
facts were checked, implementation/performance acceptance remains pending.

## 9. Açık sahip soruları

- İlk sürüm için **düz + pah kırılmış + yuvarlatılmış** üçlü uygun mu; klasik profil bunlardan birinin
  yerini alsın mı? Öneri: bu üçlüyle başlayıp klasiği sonraya bırakmak.
  → **Owner answered 2026-10-28:** evet (flat, chamfered, rounded first; classic later).
- Lamine eşleştirmesi ahşap dışı/bilinmeyen zeminde uyarıyla sabit meşe görünümüne dönsün mü?
  Öneri: evet; gerçek ürün veya birebir desen eşleşmesi vaat edilmesin.
- Geometrisi değişen duvarın ayarı uyarıyla korunup kullanıcıya yeniden uygulatılsın mı?
  Öneri: evet; otomatik olarak başka duvara taşınmasın.

These are proposed product defaults for implementation approval, not blockers to writing this spec.
