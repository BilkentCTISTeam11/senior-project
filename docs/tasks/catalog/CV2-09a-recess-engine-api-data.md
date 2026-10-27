# CV2-09a — Recessed placement data, API and shared engine

Date: 2026-10-27. Status: concrete draft for independent architect/owner review; not implementation approval.
Verified source HEAD: `1b79b4e`. Parent: `CV2-09-recessed-items.md` §6 R1–R11 are binding;
CV2-07 effective anchors and CV2-08 support rules remain in force unless explicitly extended here.
Recessed items are required scope, not an exclusion. Companion: `CV2-09b-recess-editor-render.md`.
This specification pass changes docs only; no DB, server, network, commit or stash operation.

## 1. Goal and verified starting point

Allow a recessed sink/hob/inset basin on one compatible host, and a tap on a recessed sink/basin,
with identical server/browser geometry. Keep ordinary countertop basins and freestanding cookers
ordinary products. No new stored placement-mode enum.

| Verified current behavior | Source (repository-relative file:line) | Required extension |
| --- | --- | --- |
| Item already stores SURFACE, parent ID and asset version | `packages/scene-schema/src/index.ts:186`, `:191`, `:198` | Retain wire format; mode is derived from catalogue metadata |
| Rules have carriesItems only; assets have bounds and heightMap | `apps/api/prisma/schema.prisma:443`, `:725` | Add rule and per-asset recess metadata |
| Effective anchors union product anchor with rule; capability excludes non-object/bundle | `packages/scene-engine/src/anchors.ts:34`, `:54` | Preserve anchors and object/bundle guard |
| Host resolver rejects all parents of parents | `packages/scene-engine/src/surfaceBindings.ts:11`, `:30` | Permit exactly the restricted tap chain |
| Support samples every intersected map cell, rejects holes/unevenness; absent/invalid map uses bounds | `packages/scene-engine/src/surfaceSupport.ts:86`, `:135` | Retain for original host top; explicit stricter recess containment |
| Base-height policy returns top unchanged; carry is one-pass over direct parents | `packages/scene-engine/src/surfacePlacement.ts:8`, `:29` | Depth-aware base and graph-safe transitive utilities |
| Validator requires carriesItems and base at top; same-host pairs only warn | `packages/scene-engine/src/validation.ts:277`, `:297`, `:502` | Recess capability, clearance, pair blocking and restricted depth 2 |
| API and browser map current asset metadata by product ID | `apps/api/src/rooms/designs.service.ts:224`, `:234`; `apps/web/src/editor/editor.store.ts:359` | Resolve depth from that exact geometry asset |
| Editor payload exposes current geometry but historical versions expose only URLs | `apps/api/src/catalog/products.service.ts:255`, `:269` | Explicit version-policy decision before shipping 09b |
| Saved relationship baseline contains identities only | `packages/scene-engine/src/surfaceBindings.ts:37`; `apps/api/src/rooms/designs.service.ts:264` | Never infer historical depth from proposed scene |

`CV2-08b-validation.md` records final isolated desktop/mobile E2E and full checks on 2026-10-26.
Those are inherited evidence, not checks run for this spec. Its current-geometry/pinned-render gap
is still visible in code; do not repeat parent R10's historical claim of no saved SURFACE scenes.

## 2. Allowed implementation files and ownership

This is a future implementation allowlist, not authorisation to edit code in this docs task:

- `packages/scene-engine/src/{anchors,validation,surfaceBindings,surfaceSupport,surfacePlacement,index}.ts`,
  a focused new recess helper and their tests/owned existing heightMap fixtures.
- `packages/scene-schema/src/index.ts`: parent-link documentation only unless architect identifies a
  necessary shared type; no new anchor/mode or scene version.
- `apps/api/prisma/schema.prisma`, one new additive migration, a new frozen recess-rule snapshot and
  generator under `apps/api/prisma/{seed,scripts}/`; `apps/api/prisma/seed/catalog.ts` integration.
  Never edit historical migration SQL/snapshots.
- `apps/api/src/catalog/{placement.ts,products.service.ts,dto/product.response.ts}`, room
  `designs.service.ts`, admin placement/assets and vendor-assets controllers/DTOs, associated tests.
- OpenAPI source/generated output and `packages/api-client` generated types only via repository generator.
- `apps/web/src/editor/editor.api.ts` and the metadata mapping in `editor.store.ts`; admin placement
  and asset metadata controls plus TR/EN strings/tests. Editor interactions/rendering belong to 09b.
- Documentation/validation evidence under `docs/tasks/catalog/`.

**Parallel-track boundary:** do not edit `tools/catalog-cv2/`, `packages/catalog-manifest/` or
`apps/worker/src/catalog/`. The main implementer owns them. Request a separately reviewed handoff
for role-table/schema/gate/import integration below; 09a cannot claim end-to-end admission complete
until that lands. No seed-track cleanup, regeneration or unrelated formatting.

## 3. Data and API contract

Proposed additive fields (metres, normalized bottom-centre asset coordinates):

| Location | Field | Semantics |
| --- | --- | --- |
| Asset3D | `recessDepth Float?` / `recess_depth` | Null inherits category; finite positive value = model base to underside of supporting rim; explicit 0 selects ordinary top placement (decision D1) |
| CategoryPlacementRule | `defaultRecessDepth Float?` / `default_recess_depth` | Null means no recess default; proposed evye 0.20 only; lavabo/ocak null |
| CategoryPlacementRule | `acceptsRecessed Boolean @default(false)` | Independent of carriesItems; initially true only tezgah, mutfak-dolabi, lavabo-dolabi |
| CategoryPlacementRule | `mountsOn String[] @default([])` | Guest's permitted host category slugs; initially batarya → evye, lavabo, lavabo-dolabi, kuvet |

Shared resolution: `asset.recessDepth ?? rule.defaultRecessDepth ?? 0`, on the same current
VALIDATED asset selected for bounds/heightMap. A missing asset must not silently acquire a usable
recess from a category default: new recessed placement needs a validated normalized asset.
For positive depth require finite `0 < depth < geometricHeight`; reject invalid authored values,
never clamp/guess them. Zero is an explicit ordinary override; null clears the override. Rule
values must be null or finite positive numbers. Do not infer depth from images or automatically
convert a heightMap minimum to depth. A ring-minimum cross-check is advisory only.

Product editor/detail and bundle-member responses add resolved `recessDepth` (number, ordinary 0),
`acceptsRecessed` (boolean), `mountsOn` (array); asset payload adds nullable raw `recessDepth`.
Cards need no asset geometry, but expose category capability consistently with existing placement
metadata. Shared selector/helper must drive all response paths and `DesignsService.catalogFor`.
`ProductDims` adds those three resolved fields, missing → 0/false/[] for old fixtures/callers.
Non-OBJECT and bundle-container responses never gain placement capability. Costs unchanged.

Admin rule PUT: omitted fields preserve existing values; create defaults false/[]/null. Explicit
null clears only defaultRecessDepth; null boolean/array rejects. Validate canonical existing OBJECT
leaf slugs, deduplicate mountsOn in stable order, reject unknown/non-leaf/material/opening slugs.
Retain anchor default-in-allowed checks and transactional audit. Test actual implicit-conversion
pipe: strings/booleans/NaN/Infinity must not coerce to valid numeric metadata.

Proposed asset metadata API: `PATCH /vendor/products/:productId/assets/:assetId/placement` and
`PATCH /admin/assets/:id/placement`, body `{ recessDepth: number | null }` (required key).
Return asset ID/version and raw depth. Reuse tenant ownership, OBJECT, write-capability, asset/product
locking and audit patterns; never accept host capabilities in this endpoint. Existing ownership
pattern: `apps/api/src/assets/vendor-assets.controller.ts:177`; promotion locks: `:193`.
Pending/processing assets reject with conflict; measured bounds are needed to validate a positive
value. Editing VALIDATED metadata and whether vendor writes require admin approval is D2 below.
No automatic worker job, storage upload, model mutation or external paid call.

Migration adds columns/checks and targeted defaults from a separately frozen snapshot; preserves
anchors/carriesItems/fixture settings and unrelated categories. Missing/non-leaf categories skip
with NOTICE. Initial targeted assignment is explicit, future seed is create-only and preserves
admin edits. No backfill of asset depths from guesses. Keep rollback/repeat probes separate from
DDL. No migration execution is part of this task.

**Required seed-owner handoff:** category-roles JSON/schema fields mirror rule fields (legacy
missing → safe defaults); evye/ocak/lavabo/batarya surface origins are already bottom-centre for all three
supported sources in current code (parent R8's “null today” is stale); preserve and test this invariant
rather than claiming a missing-origin fix. All four currently allow SURFACE only; preserving a
freestanding cooker's existing product FLOOR anchor follows the effective-anchor union, not an
invented category FLOOR rule. Changing that role policy needs the seed owner's review. Current rows:
`packages/catalog-manifest/data/category-roles.json:662`, `:1030`, `:1043`, `:1087`;
gate fails missing rules at `packages/catalog-manifest/src/gate.ts:275`. Import copies explicit
asset depth to the corresponding normalized/versioned Asset3D, never a product-wide override;
missing stays null, malformed rejects. Coordinate CV2-05c variant-asset identity before implementation.
Admission reports must be regenerated by their owner after rule-table changes.

## 4. Shared engine rules and helper contract

Add one pure placement query used by validator and editor, with scene/index, catalogue dims, guest
and candidate host, returning `{supported:true, topY, baseY, kind, cutout?}` or a stable reason.
`kind` is derived (`ordinary`, `recessed`, `tap-on-recessed`), never persisted. `topY` is the physical
support plane, distinct from guest `baseY`; ray picking must use topY. Keep scene-wide pair checks
separate from raw geometry so deterministic spot selection can reject occupied openings too.

1. Index **all** scene items; duplicate/unresolved/self/missing identities block. Traverse with visited
   IDs and bounded depth; no recursion on untrusted chains. Root FLOOR/WALL must be parentless.
   Depth 1 ordinary guests keep CV2-08. Depth 2 is only batarya with mountsOn containing its immediate
   host slug, on a positive-depth SURFACE evye/lavabo attached to a valid root. No tap-on-tap,
   hob child, countertop-basin child, third level or cyclic/ambiguous root. No generic nesting.
2. Positive-depth guest must use SURFACE on one root with acceptsRecessed. It need not also have
   carriesItems: capabilities are independent. WALL mutfak-dolabi/lavabo-dolabi cannot recess-host,
   even with enabled flags. Ordinary guests still require carriesItems. The explicit batarya mountsOn relation grants fixture
   support on listed kuvet/lavabo-dolabi roots and recessed evye/lavabo even when carriesItems is
   false; it does not grant generic carrying capability to those hosts. A tap directly on kuvet or
   lavabo-dolabi is depth 1; directly on tezgah is ordinary CV2-08 (parent list's worktop example).
   Do not turn the tap's mountsOn restriction into a ban on that ordinary worktop placement.
3. Reuse original host map support/flatness query at the guest footprint; virtual cutouts do not
   mutate the map. In host-local axes every guest corner must leave >=0.03 m on all four edges,
   no overhang; rotated footprint polygon matters. Require `depth <= (topY - host.y) - 0.02`.
   `baseY = topY - depth`, stored y tolerance 0.01 m; numeric epsilon 1e-7 only.
   Cross-unit spanning blocks; do not combine adjacent host surfaces.
4. Fixture tap support (depth-2 sink/basin and depth-1 kuvet/lavabo-dolabi mountsOn paths) requires
   an unmodified valid heightMap and actual placed host base. S2 local flatness alone is insufficient:
   a tap entirely over a flat bowl bottom would pass. Proposed conservative D3 rule: independently
   set deck reference to `host.position.y + host geometricHeight`; every covered non-null cell max
   must be within 0.02 m of that reference as well as passing normal flatness. A hole/lower flat bowl
   therefore rejects. No bounds fallback fabricates fixture deck evidence. Models with a raised
   backsplash/high feature above a lower real deck may be refused by this conservative rule; they
   need a separately authored deck-region/plane contract before relaxation, never a local-low-point
   guess. Tap on a worktop strip has the worktop as parent and ordinary CV2-08 fallback applies there.
   General top-guest 0.02 m overhang stays unchanged.
5. Two positive-depth guests with positive-area overlapping full footprints on the same root BLOCK
   (conservative rim separation). A normal root guest intersecting a recessed opening gets one
   ITEM_OVERLAP WARNING; opening is the guest-local rectangle inset 0.015 m per side. Existing
   ordinary same-host WARNING stays. Parent-child contact is intentional; no broad structure,
   opening-frame, room, local floor/ceiling exemptions. Retain SURFACE STEP_STRADDLE exemption.
6. Shared cutout helper returns stable ID-sorted world-XZ oriented rectangles (centre, half extents,
   angle) and `[topY - depth - 0.001, topY + 0.001]` bands; tiny/nonpositive inset rectangle rejects
   new recess placement, not an enlarged cutout. Maximum four per root proposed D4. Both runtimes
   enforce the cap; do not drop the fifth mask silently.
7. Export graph traversal/descendant ordering and pure transitive carry for 09b: ancestors before
   descendants independent of item-array order; transform each descendant exactly once. Rigid
   movement preserves world offsets, then shared support relevels parent before child. Never mutate
   input or create editor history from engine functions. Replacement/delete integration is 09b.

Retain ANCHOR_SURFACE BLOCK with stable `details.reason` for recess-depth, recess-margin,
recess-clearance, recess-host-disabled, recess-wall-host, nested-host, cycle, deck-support,
recess-overlap and cutout-limit failures. Add localized metadata-change WARNING only after D5 is
resolved. No AI exemption; no production proposal placement path was found in 08b (parent R10
means future AI proposals omit recessed products, not that MANUAL/AI bypasses differ).

## 5. Compatibility and unresolved historical metadata

Existing saved identity baseline is trusted only from persisted scene on server and raw load /
authoritative save in web; proposed scene/undo/drag never promotes it. Extend it to validate the
whole ancestor identity chain, preserving 08 capability-warning policy. Changed guest/product,
parent/root product or malformed graph never inherits a warning exception.

Parent R10 requires metadata changes to warn and editor relevel. Current persistence has **no
saved resolved depth/capability snapshot**. Identity alone cannot prove that an invalid Y came
from a metadata change rather than a user edit. Do not implement an unrestricted saved-binding
base-height exemption. D5 must settle a trusted policy first. All margin, overlap, graph and
physical clearance checks remain BLOCK, including saved items. Server get remains readable with
issues; no silent DB rewrite. 09b load resnaps only fully resolvable supported chains.

## 6. Editor UX owned by this slice

Admin placement form exposes labelled recess-host checkbox, nullable default depth in metres and
allowed fixture-host categories; drafts follow category, preserve omitted fields, pending/write
locks and TR/EN validation messages. Asset placement control labels the base-to-rim measurement,
explicit ordinary value 0 and inherit/reset separately, and reflects moderation policy D2.
No scene host picker or shader change here; 09b must ship before consumer recessed placement is
accepted as complete. If administrative controls need broader files, list them before implementation.

## 7. Validation, acceptance and tests

- Unit/schema: resolution including null/zero/default, invalid numbers, per-version isolation,
  effective anchors and ordinary lavabo/ocak retained; migration generator byte equality, precise
  true/default/mountsOn sets, preserved admin fields and create-only seed.
- Geometry with checked-in worker-rasterized owned heightMaps (existing fixtures or offline supplied
  new fixtures): rotated roots/guests, exact/just-failing 3 cm, 2 cm clearance and 1 cm Y; raised root,
  uneven/null cells, two nonoverlapping openings, overlap block, tiny mask, fifth mask, tap on deck
  vs over a flat-bottom bowl and tub (local flatness must not pass them); reject wall vanity and spanning units. Tests must not use only flat synthetic maps.
- Graph/property regressions: reverse array ordering, duplicates including unknown-product nodes,
  cycles, depth 3, forbidden immediate parent, root capability downgrade, immutable transitive carry.
- API: real-pipe DTO validation, tenant/OBJECT/admin permissions and audit/locking; all card/detail/
  batch/bundle/select paths; design get/check/save uses shared resolution and only persisted baseline.
  Server/browser run identical fixtures and compare issue code/severity/reason/baseY/cutout values.
- Acceptance: schema/API/helper tests pass; no altered costs/ordinary placement; data handoff landed;
  D1–D6 closed; independent architect then code/API-security review and appropriate admin-web review.
  Shared build, engine/schema/API/web targeted typecheck and full impacted suites/lint; OpenAPI parity.
- Later isolated API acceptance requires reviewed harness on keyif_catalog_e2e, Redis6, API3101 only,
  uniquely owned fixtures and cleanup with before/after counts; inspect scripts before writes.
  Do not run DB/network/server checks in this docs task or touch existing dev/M8/SSH services.

## 8. Out of scope

09b interaction/render integration; 09c front slots/panel hiding (still planned, awaiting authored
slot assets); true CSG/nonrectangular openings, plumbing, structural engineering, model downloads,
paid endpoints, imported asset production and all main-implementer paths above. No live rollout,
DB/storage writes, push/PR/deploy permission is granted by this spec.

## 9. Open owner decisions / implementation gates

- **D1 — default and opt-out:** approve evye default 0.20 m and explicit asset 0 = ordinary; lavabo/
  ocak default null. Parent examples are not measured universal depths. Approve only after model
  samples confirm fallback safety; unknown assets remain inadmissible when depth exceeds height.
- **D2 — metadata moderation:** may vendors change validated depth immediately, or submit a pending
  change for admin approval/new version? Proposed: vendor edits only review-stage assets, admin
  controls validated metadata with audit. This determines final endpoint statuses and admin UX.
- **D3 — deck evidence:** approve valid-map plus independent full-height deck-plane restriction for
  fixture taps (including kuvet), accepting conservative refusal on high-feature/backsplash models;
  or require authored deck plane/regions in a revised data contract. A valid map and local flatness
  alone cannot reject a flat bowl bottom. Ordinary worktop taps retain CV2-08 behavior.
- **D4 — four openings:** approve BLOCK on a fifth recessed child per host (fixed shader capacity),
  or request a separately costed larger renderer design. Four is a shader contract, not a discovered
  current catalogue restriction.
- **D5 — metadata compatibility:** choose a trusted persisted placement-metadata snapshot/version
  mechanism (proposed, needs separate schema/API detail), or explicitly narrow R10 to capability
  warnings plus load resnap, with stale-height save blocking until relevel. No choice made here.
- **D6 — asset/render alignment:** approve current validated geometry rendering for recess-chain
  participants to match current validation, or require item/version-keyed catalogue geometry across
  both runtimes. Existing product-ID map cannot represent two versions of one product; 09b must
  not silently ship a cutout against a different model version. Coordinate CV2-05c owner first.

## Review record (2026-10-27)

Independent Software Architect reviewed both drafts. The flat-bottom bowl/tub false-support finding
was fixed by the independent deck-plane requirement in 09a §4.4/D3 and the corresponding 09b rule;
the architect re-read these revisions and closed that finding. Drafts are suitable for review;
open owner decisions remain implementation gates. No runtime/test/visual acceptance is claimed.
This docs pass checked explicit source-reference paths/line bounds and whitespace only; no code,
DB/server/network, commit or stash action was performed.
