# CV2-09d — Tap-on-sink and authored deck chain (deferred)

Date: 2026-10-27. **Deferred planning contract**, not implementation approval. Approved D3 rejects
the old deck heuristic and moves the chain here; it does not exclude recessed products from 09a2.
See [architect review C1/C1a](CV2-09-architect-review.md) and [index](CV2-09-recessed-items.md).

## 1. Scope and correction (C1, C1a; D3)

Plan a later restricted root → recessed evye/lavabo → batarya chain, fixture deck metadata and the
associated graph/carry/delete/replace/bundle paths. Nothing in 09a1/09a2/09b1/09b2 enables depth 2,
mountsOn or a special kuvet fixture path. The old “deck finding closed” review paragraphs are
withdrawn. **The deck finding is not closed**: worker AABB raster maxima + host.y+height + local
flatness cannot establish a safe deck, even with a valid heightMap and a realistic tap footprint.
The architect reproduced 672 false-positive positions on a tapered bowl; see the retained review.

For the depth-1 release, taps remain ordinary CV2-08 guests on carrying worktop/vanity/kitchen roots.
Their parent is that root, never the basin. Normal bounds fallback remains; tap-over-opening is
ITEM_OVERLAP WARNING, not claimed deck/bowl rejection. Do not tighten existing vanity behavior.
Kuvet gains no new carriesItems or mountsOn override through this work.

## 2. Required future data/engine design (C4, C13)

Before this slice can be implemented, independently review one of these actual evidence contracts:

- Preferred candidate: Asset3D.deckRegions nullable JSON of authored model-space rectangles with
  explicit y, positive extents/finite rotation and bounds validation, tied to exact geometry version.
  Moderation follows D2 (vendor ADMIN_REVIEW, admin VALIDATED/audit). Engine requires entire tap
  footprint inside **one** region and abs(tap.y-worldRegionY)<=0.01, otherwise no-deck-data/deck-support.
  Region authorship/evidence must be trustworthy; current heightMap must not auto-generate it.
- Alternative: a new worker-computed **exact top-facing sampled raster**, not triangle-AABB extrema,
  with explicit empty/unknown cells, coordinate/sampling semantics, authored override and reviewed
  backfill similar to apps/worker/src/height-map-backfill.ts. This is new data/worker work and needs
  a complete separate spec/allowlist before any implementation or backfill.

Neither alternative is selected or approved for production by this planning document. D3's rejection
and deferral are settled; future selection of a reliable evidence mechanism remains future design.

mountsOn moves entirely here. If stored as rule slug arrays, transactionally reject category slug
rename while referenced (apps/api/src/admin/admin-categories.controller.ts:191/:222); alternatively
store category IDs. Choose one before writing migration/DTO. Unknown slugs must never match as
wildcards. Intended guest allowlist: batarya → evye/lavabo/lavabo-dolabi/kuvet; this is a future
fixture permission, not generic carrying capability or a regression of ordinary root support.

Keep exported surfaceHostOf behavior unchanged (surfaceBindings.ts:11); add a separate proposed
fixtureChainOf resolver that canonicalizes unique IDs from the same scene array, breaks on unknown
products, duplicate/missing/self/cyclic nodes, and limits depth to 2. Only tap on recessed evye/lavabo
can be depth 2; no tap-on-tap, hob child, countertop-basin nesting or third level. Root remains
parentless FLOOR/WALL, wall kitchen/vanity recess prohibition stays. Any fixture-specific kuvet or
vanity path must require the chosen evidence only when opted into it; ordinary CV2-08 stays intact.

Transitive carry transforms/relevels ancestors before children, each descendant exactly once
independent of array order. Replacing/reparenting root or basin validates complete chain atomically;
refuse partial replacement/detach. Delete root removes chain, delete sink removes its tap, delete
leaf immediate; confirmation only when descendants exist. One undo restores items/lights/selection
consistently. Bundle inference needs unambiguous authored ancestry; no “first overlapping host”.
Current validated geometry policy D6 and narrow D5 baseline policy remain; no scene mode enum.

Constraints inherited from the 09 split review (no new scope): any future deck/chain read of asset data uses
the single `pickCurrentValidated` helper (09a1 §3), never a non-current asset, and the parity matrix covers it;
depth-2 behaviour must not ride silently on `RECESS_ENABLED` (index §1): its own activation gate, or an
explicit extension of that gate, is decided in the future mechanism spec and needs the owner's go; the future
chain extends `recessCutoutsByHost` (09a2 owner) and the `recessSelectors.ts` selector (09b1 owner) instead of
adding a second cutout feed; a new Asset3D column or attestation (for example `deckRegions`) is a data/process
extension that needs owner confirmation (the analogous `recessOriginVerified` column was dropped by owner decision E1, index §2).

## 3. Exact future file touchpoints (not a current implementation allowlist)

Existing verified:
- apps/api/prisma/schema.prisma; apps/api/src/admin/admin-categories.controller.ts;
  apps/api/src/admin/admin-placement.controller.ts; apps/api/src/admin/admin-assets.controller.ts;
  apps/api/src/assets/vendor-assets.controller.ts; apps/api/src/catalog/placement.ts;
  apps/api/src/catalog/products.service.ts; apps/api/src/catalog/dto/product.response.ts;
  apps/api/src/rooms/designs.service.ts.
- packages/scene-engine/src/surfaceBindings.ts; packages/scene-engine/src/surfacePlacement.ts;
  packages/scene-engine/src/validation.ts; packages/scene-engine/src/index.ts.
- apps/web/src/editor/editor.store.ts; apps/web/src/editor/editor.api.ts;
  apps/web/src/editor/SurfacePlacementUI.tsx; apps/web/src/editor/three/PlacedItemMesh.tsx;
  apps/web/src/pages/admin/AdminPlacementPage.tsx; apps/web/src/pages/admin/AdminModelDetailPage.tsx;
  apps/web/src/pages/vendor/VendorModelPage.tsx; apps/web/src/i18n/locales/tr.json;
  apps/web/src/i18n/locales/en.json.
Proposed new: packages/scene-engine/src/fixtureChain.ts; packages/scene-engine/src/fixtureChain.test.ts;
packages/scene-engine/src/deckSupport.ts; packages/scene-engine/src/deckSupport.test.ts; apps/web/src/editor/editor.deck.test.ts;
apps/web/e2e/tap-deck-chain.spec.ts. Exact migration/DTO/UI test files must be added in the future
mechanism spec before implementation. If the raster route is chosen, explicitly allowlist existing
apps/worker/src/glb.ts and apps/worker/src/height-map-backfill.ts plus new tests/backfill controls;
no implicit worker permission is granted here. packages/catalog-manifest/ and tools/catalog-cv2/
remain seed-owner handoffs, not shared edit ownership.

## 4. Acceptance tests and out of scope

Future engine fixtures must reject the architect's flat-bowl counterexample, tapered low-poly bowl
scan with real 5x8 cm footprint, and bowl positions on a fine-mesh control (see review §2); valid
**authored deck** positions on the control must pass. Do not accept a 1 cm sliver-only fix. Tests
cover empty/absent/invalid region/raster, whole-footprint single-region containment, rotation/y,
version change, bounds, moderation, slug rename/unknown category, ordinary vanity fallback regression.
Graph tests cover shuffled order/unknown-product/duplicate/cycle/depth-3, one transitive carry and
one undo for root/sink/leaf operations, atomic replacement/reparent/bundle. API/web parity and
owned tap-on-sink fixtures/visual evidence must use the chosen real contract. No deck closure claim
until independent architect/code/API-security/web review plus these tests and runtime evidence.

Out of scope now: implementing either data mechanism, adding columns/mountsOn, worker backfill,
loosening nesting, changing existing taps/vanity support, modifying GLB/seed assets or deployment.
09d does not block the approved depth-1 release. No code/test/runtime/DB/network/commit in this task.
