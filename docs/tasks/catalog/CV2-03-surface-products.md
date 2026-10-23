# CV2-03 — Vendor-backed surface finishes

ClickUp: `z8tj1hpghm`. Status: direction reviewed; executable parts require their own closure (2026-10-23).
No implementation authorised by this draft alone. Original owner requirement: every selectable
paint/parquet/tile/wallpaper is reachable through a vendor product in the canonical category tree.
This continues B after CV2-02b; A owns final assets/manifests. No live data/import/deploy here.

## 1. Verified code and problem

- `apps/web/src/editor/materials.ts` defines hardcoded `FLOOR_MATERIALS`, `WALL_MATERIALS` and
  procedural appearance; `three/surfaceTextures.ts` generates/caches colour/bump maps by key.
- `StyleSheets.tsx` FloorTab (~151), WallTab (~200), CeilingTab (~335) select these keys;
  BaseboardSection uses paint keys but belongs to the separate skirting task.
- `packages/scene-schema/src/index.ts:203–214,290–301`: MaterialRef only has `key`; floor,
  defaultWall, per-wall overrides and optional ceiling use it. Schema version 1 permits additive
  optional fields. Old scenes must still render, parse and save without forced migration.
- `editor.store.ts:768–777`: setFloor/setWall write `{key}` and use normal undo/redo commits.
- Prisma Product (~525) already owns vendor/category/price/images/variants/moderation; dimensions
  are required numbers and `isBundle` is separate. AnchorType.SURFACE means an object stacked on
  another object, not a wall/floor finish. Do not reuse that placement meaning.
- Vendor activation (~263) requires one photo; editor CatalogSheet explicitly filters `has3d:true`.
  Surface finishes need a distinct render payload and placement action, not a dummy object GLB.
- `packages/scene-engine/src/cost.ts:44`: only scene.items are priced (one unit/item).
  `apps/api/src/rooms/designs.service.ts:207` fetches catalog rows only for scene.items;
  authoritative evaluation and `messaging.service.ts:348–380` use this snapshot.
- Public product detail/cards, web/mobile model viewers, bundles, placement validation, worker asset
  queues and moderation currently assume object-like product semantics to varying degrees. Every
  affected consumer must branch on product kind before release; compatibility isn't proved by schema.

## 2. Proposed delivery split

1. **03a: nonpublic kind foundation and legacy isolation.** Exact small spec in
   [CV2-03a](CV2-03a-kind-foundation.md). Keep numeric dimensions/legacy DTOs unchanged, default every
   old row to OBJECT, DB admission check rejects every SURFACE row. Legacy guard work is deferred to
   the same later change that relaxes admission. This part needs no textures or accepted A assets.
2. **03b: object-consumer boundaries while admission stays closed.** Exact read-only inventory and
   concrete guard spec precede nullable surface state; public/own/admin/import/model/worker/scene
   consumers retain object semantics. Architect may split API/worker delivery further.
3. **Later admission/authoring part:** explicit opt-in surface DTO/route, nullable N/A fields only
   behind that contract, real persisted-draft integration matrix, conditional readiness/moderation.
   Replace 03a's gate only with all required legacy guards in place; publication remains closed.
4. **Immutable appearance/map part:** authoritative product/variant/version tuples, trusted storage,
   history/withdrawal/revocation and map-specific image processing. Concrete contract still required.
5. **Scene/reference/area/cost/snapshot part:** writer capability guard, owned room input, reference
   transitions, consistent quantity/unitPrice/lineTotal and both inquiry snapshot readers.
6. **Editor/public/mobile UX and accepted content:** target-aware apply/rendering, authoring UI,
   save/undo/estimates, old-client upgrade behavior and A's accepted licensed material payloads.
   Split accepted-content-only follow-up if A is still pending. No duplicate generation/paid APIs.

Later suffixes remain provisional until each concrete part is reviewed; CV2-04 opening and the other
ClickUp subtasks keep their identities. No staged foundation is described as complete surface support.

One spec/final review per part if implementation is substantial. This umbrella draft is the
architecture and product-decision record, not a claim that partial backend-only shipment is ready.

## 3. Proposed domain contract for architect assessment

- Reuse Product commercial identity, vendor, category, image gallery, price, availability and existing
  auth/moderation. Add a discriminator `kind: OBJECT | SURFACE`, default OBJECT for every old row.
  Bundles remain object-only; do not mix surface references into furniture bundle placement.
- Surface-specific one-to-one data: `targets` (FLOOR/WALL/CEILING), neutral base colour/roughness,
  optional validated albedo/normal/roughness map references, physical texture repeat size in metres,
  immutable appearance version and licence/provenance record. Typed DTOs with explicit limits;
  no unrestricted JSON, arbitrary user URLs, HTML or executable shaders.
- A paint may be a solid colour; parquet/tile/wallpaper need a repeatable texture. Gallery photos
  and texture maps are different roles and must retain their separate licence records. No fake GLB.
- OBJECT dimensions/DTOs remain numeric and positive. 03a adds no nullability. Later SURFACE N/A
  dimensions may be nullable only with an explicit surface-aware response/route; existing object
  list/detail/batch/cards and model pipeline remain object-only. No fabricated 0/1 metre dimensions.
  An old native build/cached bundle is not upgraded by merging web/API code. Kind becomes immutable.
- Owner decision (2026-10-23): normalise surface Product.price to TRY per square metre;
  object prices remain per item. Make the unit explicit in API, forms, cards and snapshots.
  Never silently interpret a paint can/roll/box price as an area price. Pack/litre/coverage conversion,
  waste factor, labour, shipping and procurement rounding are not inferred without input.
- Category must be an active leaf in `yuzey-malzemeleri` (boya/parke/fayans/duvar-kagidi), allowing
  admin descendants. Use target metadata, not string matching product names, for eligible surfaces.
- Image processing reuses trusted storage and content sniffing: vendor-owned authenticated uploads,
  bounded decoded dimensions/bytes, safe output encoding and generated keys. No server fetch of
  arbitrary URLs. Asset provenance supplied by A/importer is not editable by an unrelated vendor.
- Content changes must bump moderation version, including new surface fields/maps. Hidden/taken-down
  products and suspended vendors obey existing public visibility/write policies. Test tenant isolation.

## 4. Proposed scene and persistence contract

- Keep MaterialRef.key for legacy/default fallback; later add a bounded catalogue reference to an
  immutable owned appearance version. Define product/variant/version as one authoritative tuple;
  mutable current-row version numbers or client URLs are insufficient history. No gallery-map shared
  deletion: normal withdrawal retains historical references; licence revocation has a safe fallback.
  Exact retention/revocation policy is a later surfaced decision before map uploads/storage writes.
- A surface-aware writer declares support on save. Once stored references exist, an incapable
  full-scene writer receives a clear upgrade/reload error; do not allow old Zod parsing to strip
  references silently. Key-only legacy scenes remain writable. Capable explicit removal stays valid;
  no blind server merge that resurrects intentionally removed materials. Test old-schema parse/save.
- A finish applies to floor, all walls, one wall or ceiling, rather than scene.items. It does not
  increment furniture placement quota/item_count, create a collision box or become a draggable object.
- Applying all walls clears explicit per-wall overrides using the existing setWall semantics.
  A wall-specific change preserves other walls. Undo/redo, duplicate and save/reload retain references.
- Server validates product kind, target and variant ownership/availability when a reference changes.
  Define existing-reference semantics for later withdrawal/deletion: preserve appearance, show unavailable
  status/unpriced cost; do not silently replace with a different product or block unrelated old edits.
- Legacy key-only scenes render and save unchanged. Default visual surfaces may remain noncommercial
  defaults until a product is applied. Replacing the selectors must not fabricate a commercial product
  for every historical preset or imply that a default render has a vendor quote.
- New selectors offer eligible vendor products from the same tree; no separate selectable material
  library. Preserve original material definitions only for legacy rendering and explicit fallback.
  Skirting remains its separate property/preset scope (CV2-07), not a new finish object here.

## 5. Proposed estimates and contact

- Compute quantities from the owned authoritative RoomDocument, never the submitted browser area.
  Floor/ceiling use plan area; wall area uses wall length × actual height less valid opening cutouts.
  Architect must specify safe treatment of overlapping openings, variable heights, raised areas and
  dropped-ceiling geometry; do not promise accurate procurement quantities from unimplemented cases.
- Per-wall overrides replace the default-wall selection for that wall. Do not double count default
  wall and override. A material shared by multiple surfaces can aggregate quantity for the same vendor.
- Return explicit `quantity`, `unit`, `unitPrice`, `lineTotal` for surface cost lines while preserving
  existing object-line compatibility. Server calculates price from current catalog/variant state;
  fallback appearance carries no trusted price. Mark the estimate as material-only, excluding waste
  and labour when that is the selected policy.
- Product detail links and vendor contact remain usable. Inquiry snapshots include only the intended
  recipient vendor's lines/quantity/units, preserving current privacy isolation. Missing references
  appear as unavailable/unpriced without another vendor's private details leaking.

## 6. Tests and release gates

- Schema/engine: legacy fixtures identical, new references validated, finite bounded input, real room
  area, overrides, openings, duplicate/same-product aggregation, rounding, missing product and variants.
- API: wrong tenant, kind/target, unknown/hidden/deleted products, disabled vendor, invalid uploads,
  version/moderation bumps, old API clients, public filtering, authoritative cost, snapshot isolation.
- UI: paint and textured finish, branch/target filters, loading/errors/empty catalogue, apply floor /
  all walls / one wall / ceiling, undo/redo/save/reload, old scene, no furniture geometry/quota change,
  product/vendor navigation and inquiry. Both locales; mobile emulation is not phone QA.
- Appropriate code/API/security/web/mobile reviews; relevant lint/typecheck/unit/API-client/e2e gates.
  Isolated catalogue DB/Redis/ports only. Inspect all writes before running. Local commits, no push/PR.
- A's final material asset manifest, two-photo/licence requirements and accepted surface-specific gate
  are prerequisites for replacing demo content. No invented accepted assets/counts in this spec.

## 7. Decisions to resolve before implementation

1. Resolved by owner (2026-10-23): initial pricing is material-only per m²; labour, waste and package
   calculation are excluded. No pack/litre/roll coverage or procurement rounding is added.
2. Compatibility default: preserve legacy looks without invented commercial mapping. Vendor-backed
   replacements are new selections; default render fallback is not quoted. No repeated approval needed.
3. Owner resolved area scope (2026-10-23): explicitly described plan-area estimate. Standard floor /
   ceiling polygon area; wall boundary length × ceilingHeight less valid clipped opening cutouts.
   Column/structure sides, raised-floor/drop/tray risers and other additional faces are excluded and
   this limitation must be visible. No procurement/exact rendered-coverage claim. No area code in 03a.
   Exact version/variant/map retention and cost-line compatibility contracts must be frozen in later
   part specs. No unit price overloaded as total: update creator, vendor-inbox fallback and native reader.
4. A contract: accepted material textures/photos/licences and mapping. No final material manifest
   was handed over at 02b takeover; keep this dependency explicit.

## 8. Architect review disposition

[Full review](CV2-03-architect-review.md): **APPROVE DIRECTION / CHANGES REQUIRED**.
A1 (dimensions rollout), A2 (old writer loss), A3 (immutable storage), A4 (variant tuple), A5 (shared
room-aware cost + both inquiry readers), A6 (scoped area), A7 (moderation triggers/readiness) and A8
(smaller nonpublic split) are mandatory constraints. The revised split places the small nonpublic
foundation first. This umbrella does not claim those downstream contracts are implemented/approved.
