# CV2-09a2 — Depth-1 recess engine and trusted validation

Date: 2026-10-27. Concrete split under approved C1–C16/D1–D8; source checked at `df1673c`.
Depends on [09a1](CV2-09a1-recess-data-api.md); editor integration is 09b1 and shader is 09b2.

## 1. Scope and verified baseline (C2, C13)

Validate one positive-depth SURFACE guest on one parentless FLOOR/WALL root, derive baseY and
rectangular cutout descriptors, provide candidate/spot/clamp queries shared by server and web.
Scene remains SURFACE + parentItemId + world position/rotation/assetVersion; no new stored mode,
mask, scene version or client-provided authority. Depth-2 remains rejected, including tap-on-sink.
09a2 resolves recess only when the activation gate (index §1, `RECESS_ENABLED`, wired in 09a1) is on; with
the gate off the engine receives `resolvedRecessDepth=0` and is behaviour-identical to today. 09a2 therefore
merges with the gate off: its server-side `validateScene` change (`designs.service.ts:264`) is dormant until
the gate is turned on after 09b1+09b2 are deployed.

Current surfaceHostOf uses object identity and rejects nested parents
(`packages/scene-engine/src/surfaceBindings.ts:11`, `:20`, `:30`); validation matches host objects
(`validation.ts:278`). **Keep this exported function's behavior unchanged.** New proposed
recessHostOf/query functions must index the very same scene.items array as the guest/host references,
or canonicalize by unique ID before calling the old function. Never build an index from clones and
compare them to original references. Index includes unknown-product nodes; missing/duplicate/
unknown-product parent or guest breaks the relation, never first/last-wins. Use visited-ID checks
and a depth bound in new traversal; no loosened graph or transitive carry in this slice.

Verified support helper `surfaceSupport.ts:86` tests all positive-area covered cells, uses maxima,
rejects known-null/uneven cells, bounds-fallback for absent/invalid maps (:135). This conservative
raster is suitable for the existing top-support policy, **not a deck proof** (09d).

## 2. Depth, support and cutout contract (C3, C5, C12; D1, D8)

ProductDims gains acceptsRecessed, resolvedRecessDepth, recessShape, recessPlacementReason plus
`recessEligible: boolean` (default false), `recessAssetId: string | null` and `recessAssetVersion: number | null`
(default null), all from `pickCurrentValidated` (09a1 §3). Missing metadata defaults false/0/null.
`ProductDims` stays keyed by productId and keeps today's geometry for ordinary use. A root's strict-current
geometry is passed to `recessPlacement` and `recessCutoutsByHost` as an explicit per-query override and is
never merged into the shared dims map; the only case where the two differ is a root with no current asset,
which uses listing size in the recess path (same as the server today).
Only `item.anchor === SURFACE` activates depth or recessPlacementReason. FLOOR/WALL/CEILING ignore
depth metadata and retain existing placement: a FLOOR cooker with authored depth remains ordinary.
Depth >0 requires strict current validated normalized asset with server-derived recessEligible, authored RECTANGLE flange and
`0 < depth < geometricHeight`, depth<=1.5. Invalid metadata, or no current asset while the category
default is positive, or the current asset's raw depth is positive, BLOCK recess-depth/recess-shape; never
borrow a historical non-current model, and never read a non-current asset's raw metadata for diagnosis
(09a1 §3, one helper `pickCurrentValidated`). Default
activation and per-asset resolution follow 09a1; unknown/round fallback assets remain ordinary.

Proposed pure query `recessPlacement(scene, products, guest, candidateHost, polygon)` returns
`{supported:true, topY, baseY, cutout}` or `{supported:false, reason}`. Scene-pair/cap checks are also
available to the candidate path; raw support alone cannot authorize a new item.

Export from `recessPlacement.ts`: `recessCutoutsByHost(scene, dimsById, polygon, rootGeometry?): Map<hostItemId,
{ cutouts: RecessCutout[]; overflow: boolean }>` (as built: `polygon` is the room floor polygon, needed for a WALL root's rotation and
the support top; `rootGeometry` is the per-query strict-current root override; `recessPlacement(scene, products, guest, { id }, polygon, rootGeometry?)`
has the same two extra inputs and canonicalises the root by unique id). `cutouts` holds at most four, first four by ascending
guest ID, result independent of `scene.items` order; `overflow` is true when the cap is exceeded
(the same condition as `cutout-limit`). `RecessCutout = { guestId, cx, cz, hx, hz, rotationY, yMin, yMax }`.
09a2 owns this saved-scene feed and the "first four by ID" rule; 09b1 owns the store selector that calls it
(`recessSelectors.ts`) and 09b2 only consumes the result (no renderer-side sorting or slicing).

- Root must have acceptsRecessed; carriesItems is independent for recessed guests. Ordinary guests
  still need carriesItems. WALL mutfak-dolabi/lavabo-dolabi are never recess hosts. Single host only,
  no bridging two units, SURFACE root, CEILING root or host with a parent.
- Use original root map/bounds top support before virtual holes. Every rotated guest corner in root
  local XZ must leave >=0.03 m on all four edges, no overhang. Reuse footprintOf and
  placedItemRotationY, including WALL normals. Do not weaken ordinary CV2-08 0.02 m overhang/flatness.
- h=topY-root.y; require depth<=h-0.02; baseY=topY-depth. Stored y finite and
  `abs(y-baseY)<=0.01`, roundoff epsilon 1e-7. Room, local floor/ceiling, structure and opening-frame
  checks stay hard checks; no broad collision exemption. Retain SURFACE STEP_STRADDLE exclusion.
- Shared descriptor: guest ID, world-XZ centre/half extents/rotation, inset 0.015 m on both local
  axes; y band [topY-depth-0.001, topY+0.001]. Nonpositive inset extent blocks, not an enlarged mask.
  Shared pure `recessMaskContainsPoint` predicate (proposed) and constants supply shader uniforms and
  CPU picking, with boundary behavior tested once. No host mesh/map mutation or persisted polygon.
- Only rectangular flange coverage is supported. Round/oval and rounded-corner shapes whose flange
  does not cover the inset rectangle stay ordinary. An authored RECTANGLE assertion is required;
  a rectangle bounding box alone is insufficient. Rectangular inset-basin fixtures are the E2E case;
  rounded-corner rejection and no exposed corner gaps belong to the visual admission regression.

## 3. Pair issues, capacity and localisation (C10, C11; D4)

Positive-area intersecting **full** recessed footprints on the same root yield ANCHOR_SURFACE BLOCK
recess-overlap; use explicit SAT epsilon 1e-7, not convexPolygonsOverlap's default 1e-4
(`packages/scene-engine/src/geometry.ts:69`). Edge touching is allowed; test micro-overlap just
above numeric epsilon without changing global collision tolerances (C19). Suppress the legacy same-host ITEM_OVERLAP WARNING for that pair; ordinary-over-opening remains WARNING, never a blanket overlap BLOCK. An ordinary guest
(including a tap on the worktop/vanity) over a recessed inset opening receives one ITEM_OVERLAP
WARNING with details.kind=surface-guests. Preserve ordinary/ordinary overlap warnings. Deduplicate
ordinary/recessed warnings if the full-footprint legacy test also matches; no duplicate severities.
Intentional root/child contact remains exempt from floor-pair warnings only as in CV2-08.

At most four positive-depth guests per root. Query **candidate proposed scene before commit** for
new/move/reparent/replacement operations; reject the operation causing overflow, never use ID order
to demote a previously placed sink. Moving within the same host does not increment the count.
Saved/crafted overflow yields one host-level ANCHOR_SURFACE BLOCK, details.reason=cutout-limit,
itemIds=[host, all its positive-depth children], including all children regardless of sort order.
Renderer fallback is exactly `recessCutoutsByHost(...).cutouts` (first four unique children by ascending
ID, decided here) with `overflow` driving the explicit limitation (09b2).

No new IssueCode: new BLOCKs use ANCHOR_SURFACE. Existing capability WARNING uses
SURFACE_HOST_NO_LONGER_ALLOWED, existing overlap uses ITEM_OVERLAP. The following table is the
complete **new** details.reason vocabulary and intended TR/EN copy-key mapping. Existing geometry/
footprint/hole/uneven/base-height and missing/ambiguous/self/invalid/unknown-host reasons retain their
current meanings; no deck-support/no-deck-data reason ships before 09d.

| details.reason | Severity | TR/EN key under editor.recess.reasons | Meaning |
| --- | --- | --- | --- |
| recess-depth | BLOCK | depth | Missing strict-current geometry or invalid positive depth |
| recess-shape | BLOCK | shape | Authored positive recess is not an admitted rectangular flange |
| recess-margin | BLOCK | margin | Less than 3 cm on a host-local edge / spanning units |
| recess-clearance | BLOCK | clearance | Below-top depth exceeds h-2 cm |
| recess-host-disabled | BLOCK | hostDisabled | New relation on a host without acceptsRecessed |
| recess-wall-host | BLOCK | wallHost | Wall kitchen/vanity root |
| recess-overlap | BLOCK | overlap | Two recessed footprints intersect |
| cutout-size | BLOCK | size | Inset opening is degenerate |
| cutout-limit | BLOCK | limit | More than four openings |

Store maps those keys and existing base-height/support/graph failures explicitly (09b1); never shows
raw English engine messages as Turkish UX. Shared query reasons drive store notices and issue UI.

## 4. Compatibility, asset parity and wiring (C5, C8; D5, D6)

No metadata snapshot. GET remains readable with issues; stale check/save base-height BLOCK remains
until editor relevel. Same saved (guest ID/product/SURFACE/parent ID/host product) may retain a
capability downgrade WARNING for acceptsRecessed, using persisted server baseline and raw load /
authoritative save browser baseline only. No proposed document/undo/drag promotion. Changed tuple,
new ID/product/parent or malformed graph BLOCKs. Geometry/margin/depth/overlap/cap never inherits a
warning exemption. Existing carriesItems/anchor baselines remain intact. Saved SURFACE scenes can
exist; no claim that they do not.

DesignsService.catalogFor adds strict current metadata to ProductDims (existing query :224, which must also
select `isCurrent`/`status` for `pickCurrentValidated`). 09b1
uses the identical asset and resolver for recess participants (root and positive-depth guest) from
currentValidatedAsset. Host without a current model may use listing dimensions/bounds fallback
and proxy; positive-depth guest cannot. Include newest-validated/no-current fixture (legacy API
asset may exist but is never used for depth). Participant geometry uses current, so visible drift
from saved assetVersion is accepted under D6; item.assetVersion remains unchanged. Other items keep
legacy rendering. Geometry-keyed versions/variants wait for 05c.

## 5. Exact implementation files

Existing: packages/scene-engine/src/validation.ts; packages/scene-engine/src/surfaceBindings.ts;
packages/scene-engine/src/surfacePlacement.ts; packages/scene-engine/src/index.ts; packages/scene-engine/src/surfaceSupport.ts only
for shared non-behavior-changing numeric/geometry reuse; packages/scene-engine/src/surfaceValidation.test.ts;
packages/scene-engine/src/surfacePlacement.test.ts; packages/scene-engine/src/surfaceSupport.test.ts;
packages/scene-engine/src/fixtures/surface-support.json; apps/api/src/rooms/designs.service.ts;
apps/api/src/rooms/designs-surface.spec.ts; apps/api/src/rooms/designs-placement.spec.ts.
New proposed files: packages/scene-engine/src/recessPlacement.ts;
packages/scene-engine/src/recessPlacement.test.ts; packages/scene-engine/src/recessValidation.test.ts;
packages/scene-engine/src/fixtures/recess-support.json (only owned raster fixture data/provenance).
No scene-schema format change. 09a1 owns metadata definitions; 09b1 owns store/i18n wiring;
09b2 owns shader. Any API query dependency is added through 09a1, not an alternate resolver.

## 6. Acceptance tests and out of scope

Real worker-rasterized owned heightMap fixtures plus corrupt/synthetic edge cases: rotated root/
guest, all wall normals, raised floor, exact/just-failing 3 cm/2 cm/1 cm thresholds, null holes,
uneven/empty/invalid map, fallback top, tiny mask, two holes, intersecting recess pair (one BLOCK,
no WARNING), ordinary tap-over-opening WARNING once, four/fifth capacity and lower-UUID candidate,
saved overflow marks host+all children. Unknown/duplicate IDs/products, cloned-reference caller,
nested/cyclic parent rejects; exported surfaceHostOf regressions remain unchanged. FLOOR cooker
ignores positive metadata. Round/oval/rounded-corner admission and no-current divergence tests.
Rounded-corner fixtures (S-07): a rounded-corner sink with `recessShape=null` and a positive depth request
is refused with `recess-shape`, and the host is left uncut (an engine cannot detect a rounded sink falsely
authored as RECTANGLE; that is a moderation risk, 09a1 §4 admin approval, not an engine test).
**Gate tests (S-01):** gate off: `validateScene` output on a fixture with populated positive metadata is
identical to the pre-change output (server and web); gate on: the tests above. **Cutout feed tests (S-03):**
shuffled item order gives identical `recessCutoutsByHost`; five children give four cutouts +
`overflow=true`; matches the `cutout-limit` issue itemIds. **Parity matrix (S-02):** (current |
newest-validated-only | none) x (rule default null | positive) through `designs.service.ts`, detail,
`editorBatch` and web `dimsOf` give identical `(resolvedRecessDepth, recessEligible, reason)`; with no current
asset and no positive default a saved sink at `baseY` gets the legacy `base-height` BLOCK identically from
server and browser. **Override test (S-04):** the same product used as a recess root and as an ordinary host
keeps today's geometry in the shared dims map; only the explicit per-query override carries the strict-current
geometry.

Server/browser fixture parity compares baseY, topY, descriptors and code/severity/reason/itemIds;
real get/check/save baseline tests cover capability downgrade vs changed tuple and stale height.
No AI exemption; future AI proposals omit positive-depth products, no new proposal path assumed.
Shared build, full engine/API impacted tests/typecheck/lint; isolated real API harness only after
independent code/API-security review and fixture cleanup review. This spec-writing pass runs no DB.

Out of scope: mountsOn/deck/kuvet/tap-chain validation, transitive carry, new defaults, generic
collision relaxation, renderer/store interaction, ellipse masks, geometry variants/import production.
09a2 is not a consumer feature release alone: 09b1+09b2 must be deployed before the gate is turned on (index §1).

## 7. As-built notes (implementation and reviews, 2026-10-27)

- Shared mapper `productDimsOf` (packages/scene-engine/src/productDims.ts) builds `ProductDims` for the server and the web; a positive
  resolved depth without an authored RECTANGLE on the strict-current asset becomes a loud `recess-shape` request there (never silent).
- `validateScene` may emit several BLOCKs for one guest (for example disabled host plus margin): UI must expect that. An over-cap host
  is one `cutout-limit` BLOCK and no pairwise `recess-overlap` for that host; within the cap each intersecting pair is its own
  BLOCK (up to 6 per host), which 09b1's issue UI should group per host.
- The capability downgrade WARNING for a saved recessed sink uses its own text ("no longer accepts recessed items", `details.kind=recess`).
- The `PLACEMENT_BLOCKED` 400 body carries at most 10 issues plus `issueCount`/`truncated` (response body only, never `validateScene` output).
- A saved ordinary-top sink that later becomes recess-eligible keeps only a capability WARNING after relevel on a root without
  `acceptsRecessed` (D5, persistence-only baseline); the enable-step preflight lists them.
- `RECESS_WALL_NON_HOSTS` is slug-based (`mutfak-dolabi`, `lavabo-dolabi`); a category rename re-admits wall units (see 09d slug-rename safety).
- Enable step: run `apps/api/prisma/scripts/recessPreflight.ts` (read-only) against the target DB first; see CV2-09a2-validation.md.
