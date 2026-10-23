# CV2-03 architect review

Date: 2026-10-23. Reviewer: successor Codex Software Architect.
Reviewed: `docs/tasks/catalog/CV2-03-surface-products.md` and relevant live repository sources in
`/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`.

**Verdict: APPROVE DIRECTION, CHANGES REQUIRED BEFORE IMPLEMENTATION.** The commercial identity
should remain in Product, with a distinct surface application/render contract. The current umbrella
draft is a useful discovery/split document, but intentionally unresolved compatibility, storage and
quantity contracts prevent it from being an executable 03a/03b implementation spec. There is no reason
to introduce services, CQRS or a generic material framework. Use the existing monolith, Prisma and
pure scene-engine boundary.

This review was read-only except for this requested report. No app/spec/WIP edits, test execution,
server activity, database/storage actions, paid calls or external research were performed. Product
choices in draft §7 are not treated as approved. Source line numbers describe the inspected tree and
can move when CV2-02b is committed.

## What is sound

- Product remains the vendor/category/gallery/price/moderation identity; a surface-specific relation
  avoids duplicating commerce or a second taxonomy. A distinct `kind` is appropriate.
- `AnchorType.SURFACE` must retain its existing object-on-object meaning; a finish is not a
  furniture item, collision volume, placement quota increment or dummy GLB.
- Retaining old key-only appearances and avoiding automatic invented commercial mapping is the safe
  compatibility default. All-wall vs one-wall behavior can reuse the current undo/redo operation.
- Trusted uploads, separate gallery/map roles, licence records, finite bounded appearance fields,
  recipient-only inquiry data and server-derived quantities/prices are the right constraints.
- The proposed backend → engine/scene → UI → content split is directionally sensible if each
  implementation part has a concrete spec and the parts are not shipped independently by accident.
  A's final licensed material assets remain a real dependency; 02b's completion does not supply them.

## Required specification changes

### A1 — High: define an actual public contract/rollout for nullable dimensions

Evidence: `apps/api/prisma/schema.prisma:525–545`; `apps/api/src/catalog/products.service.ts:6–25,
138–170,183–185,385–387`; `dto/product.response.ts:34–36,97–99,166–168`; web
`catalog/catalog.api.ts:4–29,61–70,237–238`; mobile `catalog/detail.ts:4–7`.

The existing DTOs and clients require numeric dimensions. Mobile multiplies dimensions directly;
JavaScript converts null to zero, so an apparently harmless nullable migration can show 0 cm rather
than signal an unsupported type. `cardsByIds` is reused by favorites/vendor/home surfaces, not just
one listing endpoint. “Audit all clients” is necessary but not an implementation contract. An old
native build or a cached web bundle is not updated by a single main PR.

Before 03a choose and document one of these strategies:

| Option | Benefit | Cost / obligation |
| --- | --- | --- |
| Explicit surface-aware response/route or API capability/version, legacy responses remain OBJECT-only | Preserves existing nonnullable object DTOs and old consumers | New surface-aware requests/DTOs and visibility rules on every shared/public endpoint |
| Discriminated product union with nullable surface dimensions across the public API | One uniform current-client model | Breaking contract rollout; must state how old clients are blocked/upgraded or kept from receiving SURFACE rows |

Recommended initial approach: retain the **logical** discriminated product domain, introduce a
surface-aware response contract, and keep the old object placement/batch contract object-only until
all callers opt in. Nullable surface dimensions in storage are acceptable once object positivity is
conditionally enforced, but do not let nulls flow through the old ProductDims/model pipeline. Do not
invent 0/1 metre geometry to preserve a DTO. Default kind OBJECT, preserve existing row values, and
make kind immutable after creation unless a separately reviewed conversion exists.

03a must enumerate list/detail/batch/cards-by-ids/home/favorites/vendor/admin/CSV/import/export,
model upload/model request/worker/bundle consumers. In particular CSV import currently creates an
object with required dimensions and FLOOR (`vendor-imports.service.ts:448–526`); reject surface
mutation through that legacy path until it has a surface contract. Object GLB upload currently accepts
any owned product (`assets/vendor-assets.controller.ts:88–118`); reject SURFACE before storage/queue
writes. These guards are server-side, not just hidden buttons.

### A2 — High: additive Zod fields are not round-trip compatible with older editors

Evidence: `MaterialRefSchema` (`packages/scene-schema/src/index.ts:203–207`) is a Zod object with
only `key`; `SceneDocumentSchema` composes it. Design save parses and **replaces the complete scene**
(`apps/api/src/rooms/designs.service.ts:106–141`).

An older editor can load a new scene, parse out unknown nested material product fields, then save
using the current baseVersion. Optimistic concurrency prevents a stale version, not a current version
whose parser stripped unknown fields. Therefore “optional fields, schemaVersion 1” alone does not
protect product references or their appearance on save.

The concrete 03b spec must choose a writer-capability/version guard or a schema version migration
with legacy reading. Recommended minimal choice: new editor saves declare the material-product write
capability; when the stored scene contains such references, the server refuses incapable full-scene
replacement with a clear upgrade/reload error. New capable writers can explicitly remove/replace a
finish; do not silently merge old references back over an intentional new selection. Specify that
key-only legacy scenes remain readable/writable. Test a real old-schema parse→save round trip,
not just parsing an old fixture with the new schema.

### A3 — High: define immutable appearance history and storage deletion policy

Evidence: draft proposes a one-to-one Surface relation, an “immutable appearance version” and a
fallback. Existing gallery uploads re-encode to JPEG and delete their storage object immediately on
photo removal (`vendor-products.controller.ts:312–348,368–382`).

A version number on one mutable row is not version history. A scene snapshot containing public URLs
does not retain a file after that URL is deleted. Reusing ordinary photo records for texture maps
would also allow a gallery edit to break historical appearances. The map channel/colour-space
requirements differ: albedo is colour data, normal/roughness are linear data; arbitrary rotate/JPEG
processing is inappropriate for normal maps.

Specify a small immutable `SurfaceAppearanceVersion` record keyed by product+version (plus explicit
variant mapping, see A4), using generated owned storage keys and derived public URLs. Separate map
objects from gallery lifecycle, constrain decoded image dimensions/bytes/channels and repeat metres,
use a map-appropriate output policy, and validate all map ownership before committing a version.
Use one transaction for the authoritative metadata/version switch; state orphan upload cleanup when
storage succeeds but DB fails. Do not overwrite an existing version or accept client-supplied URLs
as trusted identity. A can provide accepted map metadata through the importer contract; B validates it.

Decide retention precisely: normal catalogue withdrawal may keep historical appearance for existing
designs; legal/licence removal may require revoking the files. Preserve reference identity and a safe
solid/legacy fallback when an asset is revoked; do not promise permanent serving of revoked content.
This policy affects licence/privacy/cost and must be surfaced if it differs from existing owner rules.
The renderer/cache key must include appearance version and map roles; dispose replaced textures and
handle CORS/load failures with the defined fallback, not arbitrary external fetches.

### A4 — Medium: lock the first surface variant semantics before coding

Evidence: `ProductVariant` currently stores type/value/priceDelta/availability, not an appearance
version; vendor variant updates replace/delete entries (`vendor-products.controller.ts:221–228`).
The draft's “variant id if relevant” cannot implement a stable material contract.

Choose explicitly: either surface v1 is one appearance per product and rejects surface variants, or
selected variants have an authoritative product-owned appearance-version mapping and unit-consistent
price deltas. Recommended if variants are retained: one optional variant association per immutable
appearance version; validate product/variant/version as one tuple, including deleted/unavailable
variants. Existing saved references retain their snapshot/version; new application of an unavailable
variant is rejected. Never match by display name or let changing a live variant silently rewrite all
saved material appearance. The product/family presentation policy is an owner-facing scope choice;
the ownership/version validation is an implementation requirement.

### A5 — High: make the cost API room-aware and separate unit price from line total/counts

Evidence: pure `summarizeCost(scene, products)` has no RoomDocument and treats each `unitPrice` as
one item's entire cost (`packages/scene-engine/src/cost.ts:8–82`). `DesignsService.catalogFor` collects
only scene.items and populates both dims/priced maps (`designs.service.ts:207–248`). Messaging independently
calls it and recomputes cost without a room (`messaging.service.ts:348–374`). Vendor inbox recomputes
legacy totals by summing unitPrice and uses `ownLines.length` as itemCount
(`vendor-inbox.service.ts:253–300,333–348`). Mobile snapshot/UI also displays unitPrice directly
(`messaging/DesignSnapshotCard.tsx:36–42`, `messaging/designs.ts:3–13`).

A DTO-only addition would underquote e.g. 20 m² at 100 TRY/m² as 100 TRY in existing inquiry consumers.
Do not overload `unitPrice` to mean total in one surface, base price in another. Specify one shared
server evaluation use case providing owned room + parsed scene + authoritative product snapshots to
the pure engine. Editor preview uses the same formula with local room; server remains authoritative.
Collect both object and material product ids, but only OBJECT rows enter ProductDims/validateScene.

Suggested explicit line contract: stable lineId/source (`ITEM` or material target), product/variant,
quantity/unit, unitPrice, lineTotal and vendor. Legacy object lines default quantity=1/unit=EACH and
lineTotal=unitPrice; a missing-field compatibility reader may default legacy snapshots, but new
snapshots must preserve quantity/units/total without loss. Define object itemCount separately from
cost-line count; neither a square metre nor aggregated finish product becomes a furniture placement.
Update both snapshot creation **and** vendor-inbox legacy-total fallback, web cost/inquiry UI and
native snapshot parsing. Retain recipient filtering before returning or enriching any line. Choose
consistent integer-cents/decimal arithmetic and quantity precision/rounding once; test priceDelta in
the chosen unit. New mixed-unit price filters/sorts need explicit unit display/semantics, not a hidden
reinterpretation of existing per-item values.

### A6 — Medium: freeze a precise first area contract instead of promising all rendered coverage

Evidence: RoomDocument has uniform ceilingHeight, openings, raisedAreas, ceilingAreas, ceilingFrame
and structures (`scene-schema/index.ts:156–174`). There is no variable per-wall height today.
`extrudeRoom` includes raised/drop risers and structural meshes (`scene-engine/extrude.ts:536–674`),
while floor and ceiling base planes remain full polygons. Simply summing all mesh triangles would
double count hidden horizontal underlays. RoomsService rejects overlapping opening spans and out-of-
wall openings at normal creation/update (`rooms.service.ts:301–325`), but a bare schema parse does
not perform all those geometric checks.

For a first plan-based estimate, specify floor/ceiling polygon area and boundary-wall length × room
ceilingHeight minus valid **clipped** opening rectangles, override precedence and single counting.
State whether structure footprints, structure sides, raised-floor risers, ceiling-frame/drop risers,
reveals and trim are excluded. Do not label this procurement/exact rendered area. For unsupported
geometry, either return an explicit unavailable quantity/unpriced line or present a clearly scoped
plan-based estimate after the owner accepts that product behavior. Use existing trusted room
validation or reject invalid geometry before cost; never negative/NaN area. No need to build general
mesh CSG or add hypothetical variable heights to this task. Exact quantities across all those faces
can be a later concrete engine part if required. Area policy is a product decision when it changes
what is quoted; formulas/invariants belong in the implementation spec.

### A7 — Medium: surface moderation needs concrete trigger and readiness rules

Evidence: products_content_touch only compares a fixed Product column tuple
(`20261003180000_moderation_placement_proxy_meshes/migration.sql:29–47`); a separate image trigger
updates parent contentVersion (`:49–59`). New relation/map changes will not bump it automatically.
Moderation dimensions_ok currently evaluates numeric positivity in SQL and failed-check counts assume
booleans (`admin-product-moderation.service.ts:91–119`).

03a must name the changed trigger/function/new child-table trigger: kind, unit, target, appearance,
map and relevant surface-variant changes bump parent contentVersion atomically; counters/no-op writes
must not requeue. For SURFACE, use explicit readiness booleans for target/colour/map/repeat/licence as
appropriate, not nullable dimensions booleans leaking into NOT/failed-count arithmetic. Define publish
readiness separately from object GLB validation, preserving current vendor quota and admin takedown
policies. Global seed/import photo gates and current vendor activation (one gallery image) differ;
do not silently turn the owner-approved two-photo import gate into a new global vendor restriction
without naming the policy. Enforce bundle membership/object-kind and surface kind immutability.

### A8 — Medium: replace the broad split with an executable first-part spec and release checklist

The draft labels 03a “domain contract + API + validated upload + moderation + all public DTO/client
consumers”. That may be too much for one reviewable implementation, particularly before units,
appearance retention and compatibility are fixed. Recommended refinement:

1. **03a domain/migration/read contract** — exact enums/tables/checks/indexes/immutability, legacy
   object visibility, surface-aware DTO shape/query semantics, generated client, no SURFACE publication.
2. **03b authoring/readiness/versioned map lifecycle** — vendor mutations/uploads/tenant guards,
   moderation triggers, immutable published appearances, targeted API/security review.
3. **03c scene/reference/area/cost/snapshots** — writer capability, reference transition validation,
   pure engine and both inquiry readers, explicit availability/revocation/area semantics.
4. **03d editor/public/mobile UX and accepted content** — target-aware apply + rendering, actual
   products and A manifest. Split content-only follow-up if assets still pending.

Naming is flexible; do not renumber existing other CV2 subtasks accidentally. Keep surface publication
closed until all required consumers and owner choices are ready. A local migration/read-contract
commit can be reviewed independently without activating public surface products. Do not release a
backend that admits SURFACE rows through ordinary create/import routes before downstream guards exist.

## Decisions and approvals: do not burden the owner with implementation details

**Owner/product choices still needed:**

- Normalised per-m² material estimate vs native pack/litre/roll pricing and coverage/rounding. Recommend
  per-m² first if the owner wants a material-only estimate; make the unit explicit, never infer conversion.
- Plan-based estimate scope/exclusions vs exact coverage for complex room structures. Recommend an
  explicit scoped/unavailable treatment first rather than pretending exact procurement quantities.
- Whether to support surface variant families immediately if this changes catalogue product grouping.
- Any new retention/legal-removal policy with storage/cost/licence implications must be surfaced.

**Do not ask the owner to repeat preservation authority:** keeping existing key-only scenes looking
as before and avoiding invented vendor assignment is a compatibility requirement/default. Only a
request to retroactively map/quote historical presets would need a new product decision. The draft's
second owner question can be reframed as a stated preservation policy, not a blocker to 03a.

**Routine architect/implementation resolutions:** reuse Product commercial identity; keep placement
AnchorType separate; kind/version/tenant invariants; explicit DTO capability strategy; immutable map
history and guardrails; pure engine with room input; trigger coverage and no-op behavior; mapping
old snapshot defaults; object-only model/bundle/CSV guards. Write these concretely in the first-part
spec and expose major compatibility/retention tradeoffs to the owner before execution, without asking
for a field-by-field schema design.

## Minimum next action

Revise the umbrella with these constraints, obtain only the actual unit/estimate product choices,
and write a concrete 03a read-contract/migration spec with the chosen compatibility strategy. Then
architect must-fixes can be closed before %46 implements it. A's absent final manifest does not block
schema/read-contract design, but it blocks claiming accepted surface seed/content or end-to-end
vendor-product coverage. No instruction here grants a live migration, publication, paid endpoint or
cross-worktree write.
