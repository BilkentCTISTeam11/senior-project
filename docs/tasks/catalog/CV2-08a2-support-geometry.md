# CV2-08a2 — Shared surface support geometry and trusted validation

Status: architect APPROVE WITH CLARIFICATIONS; CV2-08a2-architect-review.md A1–A8 are binding.
Base0303db0; data/API capability shipped8b8ac01.
Parent CV2-08-surface-placement.md, binding S2–S5/S9. This slice implements engine validation and
server/browser parity. Host selection, load resnap, drag/follow/delete/replacement interactions and
SURFACE anchor UI stay08b; recessed/depth2 placement stays09. No migration, seed or asset import.

## 1. Verified state and compatibility limits

ProductDims already carries resolved capability, effective anchors, geometric dimensions and current
validated-asset heightMap on both callers. validateScene currently requires only an overlapping host
for SURFACE, so floating/overhanging guests and arbitrary hosts can pass. STEP_STRADDLE currently
includes guests. Pairwise item overlap currently checks FLOOR only.

Direct production callers are DesignsService.evaluate and web validateEditorScene. Server get
uses its persisted scene as baseline; check/save parse owned persisted state separately from proposed
state. Web load uses raw saved scene, markSaved receives the returned authoritative scene. Existing
anchor compatibility stores (itemId,productId,anchor) only. Scene schema does not prohibit duplicate
IDs or bad parent graphs. Add no client-supplied privilege/baseline field to scene or HTTP DTOs.

**Correction to parent S9:** lack of UI parent assignment does not prove absence of saved guests;
the API already accepted parentItemId. Root read-only catalogue counts2026-10-26 show dev0designs,
e2e51designs/49active, both0SURFACEitems/designs. Evidence:
/private/tmp/catalog-cv2-08a2-preflight-307e7fec-b1b2-46dd-886e-2502fe567b21.json.
These local counts say nothing about live. No legacy geometry exemption is introduced: unsupported
geometry is blocked even for an old relationship. Only capability downgrade gets the narrow warning
below. Before any future live rollout, inspect legacy saved guests under the separately authorised
live procedure; this slice authorises no live access or write.

The server resolves current VALIDATED asset rather than stored assetVersion. New bounds/maps can
invalidate old support geometry; load-time resnap remains08b and is not silently added here. No data
rewrite or automatic scene migration. Valid old geometry still passes; invalid scenes stay readable
through get (validation may block a later save, as existing behavior).

## 2. Pure support-height helper

Add/export a framework-free helper in scene-engine, e.g. surfaceSupport.ts, reusable by08b without
calling the whole validator. Input: resolved host Footprint, bottomY, bounds height and unknown/null
heightMap; guest Footprint. Output discriminates supported {topY,source:heightMap|bounds} from an
explicit unsupported reason. It does not choose hosts or alter scene data.

- Require finite positions/rotations and positive finite footprint extents/host height. Invalid
  geometry yields unsupported; never NaN success. Host/guest rotation uses placedItemRotationY,
  including WALL hosts whose stored rotation is ignored. Transform all guest corners into host-local
  XZ axes using the inverse of footprintCorners' rotation convention.
- Every guest corner must lie within host-local width/depth extents plus at most0.02m overhang
  (S3); require actual positive-area overlap with the host as well. Shared numeric epsilon may be
  used only for roundoff (order1e-7m), not as a larger product tolerance.
- Structurally/semantically invalid or absent map uses full-bounds top=hostY+hostHeight. Validate
  unknown JSON without throwing: n integer1..64, both actual arrays length n², paired null cells or
  finite ordered min/max with plausible above-base range (allow worker millimetre outward rounding).
  Architect A2 pins the exact value-range guard. A valid known-null cell is a hole, never a
  reason to fall back. Entirely null maps are valid empty support and reject covered guests.
- For a valid map, sample every grid cell whose host-local rectangle has positive-area intersection
  with the guest polygon (ignore boundary-only touches). Clamp sampling to the real host footprint;
  the tolerated overhang is not fabricated extra grid area. n²≤4096 bounds the work. Require at least
  one covered cell. h=highest covered max; every covered cell must be non-null and max≥h−0.02m.
  A hole/large height difference rejects rather than guessing a top. Return topY=hostY+h.
- Do not use guest centre or its host-local AABB alone to select cells; rotated corners can cover
  a missing/lower cell. Use the existing convex SAT with an explicit small tolerance or equivalent
  polygon-cell intersection. Avoid changing openingCollision's existing behavior/guard globally.

Keep support constants shared/exported: 0.02m overhang,0.02m top flatness,0.01m guest-base height
tolerance. This is the existing conservative worker raster model, not exact shelves/mesh contact.

## 3. Host graph and capability

For every proposed SURFACE item, resolve an unambiguous unique parent from the complete scene IDs
(not just catalogue-resolved items). Missing/self/duplicate guest or host identity is BLOCK. Host
must resolve known ProductDims, anchor FLOOR or WALL, and must not itself carry parentItemId in this
slice. SURFACE/CEILING hosts and nested guests/cycles are BLOCK. No traversal recursion or silent
first/last-wins host choice. Other non-host item-schema semantics remain unchanged.

Current host carriesItems===true is required for a new relationship; missing/false is disabled.
Anchor permission is still evaluated independently with the existing trusted-anchor compatibility.
No category hard-coded host list at runtime; kind/bundle capability is already resolved by08a1.

## 4. Trusted previous relationship compatibility

Add a separate PreviousSurfaceBindings/helper derived **only from saved scene items**. Map each
unique SURFACE guest to its guest productId, parentItemId and unique host productId; host must be
FLOOR/WALL and parentless. Skip ambiguous/missing/self/invalid saved relationships. Do not rely on
the proposed document for this exemption, or add it as a field clients can supply.

For a disabled current host, issue SURFACE_HOST_NO_LONGER_ALLOWED WARNING only when proposed guest
id/product/anchorSURFACE/parent and current host id/product exactly match a valid saved binding.
Both current IDs must still be unique. Moving a pair on a still-valid top may retain the warning;
new guest IDs/products, reassignment, host replacement or malformed graphs are BLOCK. This snapshot
proves a saved relationship, not that historical capability was once true (that fact is not stored).
All containment/support/Y/room/structure/opening/ceiling checks remain hard checks even for a legacy
binding. A saved tuple is not blanket grandfathering of geometry.

Server evaluate adds previousSurfaceBindingsOf(stored). Browser stores a separate saved relationship
baseline alongside its existing anchor map, sets it from raw load(saved) and refreshes it only from
markSaved's authoritative returned scene. If savedScene is omitted, preserve the old surface binding
baseline rather than promoting the proposed scene; the old anchor fallback stays unchanged. Every existing
validation wrapper call forwards it; undo/transient edits/proposed document must not update it.
Baseline helpers never mutate input scenes; anchor baseline semantics must remain unchanged.

## 5. Validation integration and issues

- Replace overlap-only SURFACE check with graph/capability/support helper plus
  finite guest.position.y and |guest.position.y−topY|≤0.01m. Preserve ANCHOR_SURFACE BLOCK for existing callers; include stable
  details.reason for missing/ambiguous/invalid host, disabled capability, footprint, support and Y.
- Add localized TR/EN SURFACE_HOST_NO_LONGER_ALLOWED for capability downgrade WARNING.
  Guest pairs on the same uniquely resolved host whose footprints overlap produce one ITEM_OVERLAP
  WARNING with details.kind=surface-guests (existing generic localization is adequate). Separate
  hosts are not compared in this v1 rule; own host is not a floor-collision overlap warning.
- Skip STEP_STRADDLE for SURFACE guests only. Preserve room, local-floor/ceiling, opening-frame and
  structure checks; no guest-vs-wall-cabinet rule or expanded collision exemptions. No relaxed
  validation for origin:AI; a proposed guest needs the same host/geometry as MANUAL.
- Do not alter cost, product geometry selection, catalog admission, scene schema/API contracts,
  mount switch/height recommendations, editor add/move/replace/load transforms or stored positions.

## 6. Meaningful checks

Geometry unit tests cover rotated host+guest, all four wall normals, exact/just-over tolerances,
positive support overlap, nonzero hostY, raised-floor context, null holes, uneven top/backsplash,
boundary-only cells, diagonal coverage, corrupt map shapes/values and bounded malformed n. Include
checked-in16×16 map fixtures rasterized by the existing worker from owned table/shelf/uneven/holed
test meshes, with provenance and dimensions. Do not add worker/glTF dependencies to shipped engine;
a pure offline fixture generator can live in the worker test area. Handwritten corrupt maps remain
useful for invalid-data tests. No model download, storage or paid call.

Engine tests cover every graph/capability/geometry failure, unchanged saved WARNING, spoofed/duplicate
guest or host IDs, changed guest product/parent/host product, nested/cyclic graphs, same-host overlap
warning, guest/own-host exemption and STEP_STRADDLE exemption while structure/opening/ceiling remain
BLOCK. Existing FLOOR/WALL/CEILING regressions must pass; update only honest hosted fixtures (e.g.
an intended table needs carriesItems:true), never remove assertions to regain passes.

Server unit tests exercise actual get/check/save baseline wiring and current catalogue geometry;
web store tests use the real validator to prove load/markSaved/undo cannot trust a proposed binding.
Scoped typecheck/lint/shared build, complete engine/API/web suites and existing anchor regressions.
No new UI layout, so do not claim browser/native/visual acceptance for future08b interactions.

Isolated real API test: dedicated inspected config/harness, API module on ephemeral loopback port,
keyif_catalog_e2e/Redis6/keyif-catalog only, no reset/seed/migration/worker/storage. Avoid unnecessary
standard global admin maintenance setup. Create uniquely owned categories/rules/products, user,
room/design and optional validated Asset3D metadata with inert GLB URL+measured bounds+map; use an
existing approved vendor only as FK reference. Exercise real check/save/get and persisted version,
capability downgrade WARNING vs changed binding BLOCK, malformed graph and uneven/null map support.
Cleanup only owned rows in correct FK order, including interactions/assets; inspect and independently
review all write/cleanup code before execution. Save private before/after evidence without secrets
or personal scene content. Keep API3100/%82, web5273/%71, SSH%31 and M8 listeners intact.

Independent architect before implementation; independent Code and API/security plus web/editor
baseline review after implementation; fix, run checks, local commit. No push/PR/deploy/R2/live write.
