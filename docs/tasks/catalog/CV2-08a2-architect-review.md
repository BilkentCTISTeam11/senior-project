# CV2-08a2 — Independent architecture review

Date: 2026-10-26. Reviewer: Codex Software Architect sub-agent. Base: `0303db0`.
Verdict: **APPROVE WITH CLARIFICATIONS**. A1–A8 below are binding before implementation.
This approves the bounded design, not implementation, runtime results or a DB execution harness.

## Evidence and scope

Read the current AGENTS, CV2-08 binding S2–S5/S9 and proposed CV2-08a2-support-geometry.md.
Independently inspected scene-engine validation, geometry/SAT/rotation helpers, openingCollision,
worker computeHeightMap/normalisation and its existing raster test, scene-schema placed-item/scene
identity rules, DesignsService get/check/save/catalogFor/evaluate, editor wrapper/load/markSaved and
EditorPage's authoritative save callback, plus API test helpers/config/global setup.

No source, asset, environment or service was changed; only this report was written. No test, DB,
network, migration, seed, browser or paid call was executed. The local zero-SURFACE counts in the
spec are root-produced evidence, not a query performed by this reviewer and not a live-data claim.

The current engine accepts any overlapping supporting item; it does not enforce capability, top
height or containment. The schema does not resolve parent graphs or duplicate IDs. Two production
validator entry points already expose trusted saved-state boundaries, so the proposed slice can
change domain validation without inventing scene metadata or a new transport contract.

## Decision and trade-offs

| Option | Consequence | Decision |
| --- | --- | --- |
| A pure support-height helper, separate saved-binding helper and existing validator integration | One policy shared by server/editor; reusable geometry for08b; explicit compatibility boundary | **Chosen** |
| Implement host selection, automatic scene resnap and guest-follow now with validation | Earlier complete interaction, but couples geometry, persistence and transient editor transforms into one large review | Defer to08b as planned |
| Mesh-accurate contact or separate renderer/server geometry engines | More precise support, but adds unavailable mesh data/dependencies and risks disagreement | Not justified for this conservative raster-based version |

This is a coherent reviewable slice after08a1. Its cost is explicit: legacy geometry may block a
later save, current-asset changes are not auto-repaired yet, and the engine uses a conservative
raster rather than exact mesh contact. No automatic data rewrite or broad geometry grandfathering
should be hidden inside the compatibility rule.

## Binding clarifications

### A1. Numeric and coordinate contract

Keep the helper framework-free and side-effect-free. Input footprints use the engine's existing
rotation convention. With host rotation θ, inverse-transform world deltas as
localX=dx·cosθ−dz·sinθ and localZ=dx·sinθ+dz·cosθ. WALL orientation must come from
placedItemRotationY, not its ignored stored rotationY. Height is always above the host item's bottom.

Use shared product tolerances exactly: overhang0.02m, top flatness0.02m and base-height0.01m.
A numeric comparison epsilon up to1e-7m may absorb roundoff only. Use a smaller explicit positive
intersection tolerance, e.g.1e-9m with the existing SAT; its default1e-4m is inappropriate for cell
coverage. Pure boundary contact is not coverage. Reject numerically degenerate footprints/cells
for which stable positive-area intersection cannot be established; never let empty SAT axes imply
support. Non-finite computed corners/local coordinates/topY are unsupported even if inputs were
individually finite. These are numeric guards, not extra business margins.

All corners must fit the expanded host rectangle and the actual host/guest must have positive-area
intersection. A tiny guest wholly outside the real host but inside the2cm margin is unsupported.
Map sampling uses the real host footprint only. No nearest-cell or centre-only approximation.

### A2. Exact height-map validity and fallback

Treat input as unknown JSON. Require a non-array object, integer n in[1,64], actual min/max arrays
of exactly n² entries, and every pair either both null or both finite numbers. Sparse/undefined,
half-null, non-number and inverted min/max pairs invalidate the map. Inspect at most4096 pairs.

Let rounding=0.001m and numeric epsilon≤1e-7m. A finite pair must satisfy:

- min≥−rounding−epsilon;
- max≥−epsilon;
- min≤max (no business tolerance for inverted extrema);
- max≤hostHeight+rounding+epsilon.

This matches worker floor/ceil-to-millimetre bounds after bottom-zero normalisation. For accepted
max slightly below0 by numeric epsilon, use0 when computing support height; retain legitimate
positive outward rounding rather than clipping a top at hostHeight. Reject a non-finite final sum.

Absent or invalid maps fall back to full-bounds height as S2 requires. Validate the whole bounded
map before sampling, so an invalid remote cell does not create position-dependent fallback.
Valid paired-null cells are known empty support; an all-null map must reject, never fall back.
For valid covered cells, use their highest max and require every covered cell within0.02m of it;
holes or uneven support are BLOCK, not a reason to fabricate a bounds plane.

Keep this guard local to support geometry. Reworking the weaker existing openingCollision guard
would change unrelated collision semantics and is outside this slice.

### A3. Unambiguous graph before capability or geometry

Count IDs from the complete proposed scene, including items whose catalogue product is missing.
Resolve guest/host only when each ID occurs exactly once. Missing/self/ambiguous identities and
unknown host metadata block. Host must be FLOOR or WALL and have no parentItemId. This deliberately
rejects nested chains and every cycle without recursive graph traversal or first/last-wins choices.
Do not expand this into an unrelated global schema migration or reject every duplicate floor-only
scene under a new schema rule. The guest support boundary itself must fail closed.

Other host validity remains independently enforced: wall association, room/structure/opening and
vertical checks are not bypassed simply because an item can carry things. Keep existing effective
anchor checks and anchor compatibility unchanged.

### A4. Identity compatibility does not pin transforms or host anchor

Derive PreviousSurfaceBindings only from the saved scene, excluding ambiguous, missing, self or
invalid-parent relationships. Required identity is guestId/productId/SURFACE plus parentId and
hostProductId; both saved/current host must be parentless FLOOR/WALL. Host anchor need not be equal
across the snapshots. A legitimate same-product host move or FLOOR↔WALL operation can retain the
same relationship, provided current geometry and anchor rules still pass.

Disabled capability gets WARNING only for that same saved binding. Changed guest identity/product,
host identity/product, parent assignment, duplicates or graph shape cannot acquire the exemption.
The baseline proves a persisted pair; it cannot prove the old Boolean was true because that value
is not stored. Keep this limitation explicit. No geometry exception follows from the warning.

### A5. Browser baseline must never promote a proposed binding

Server evaluate must derive the new map from its separate stored argument on get/check/save.
Browser load derives it from raw saved input before any pinning transforms, and all wrapper calls
forward the separate stored map. On markSaved(version,savedScene), refresh only from supplied
authoritative savedScene. **If savedScene is omitted, preserve the prior surface binding baseline**;
do not derive a new exemption from current editable scene. This resolves the proposed spec's
ambiguous phrase about keeping a legacy optional fallback consistent. The existing anchor map's
legacy fallback may remain unchanged; it does not justify weakening the new surface policy.

Undo, redo, transient drag, commit and direct proposed document edits must not refresh the new map.
Tests must cover omitted markSaved, a fresh load resetting prior-design bindings, authoritative save
refresh and changed guest/host identity. Production EditorPage already passes result.scene, so no
transport/UI flow change is needed for this requirement.

### A6. Issues and retained checks

ANCHOR_SURFACE remains the BLOCK code with stable details.reason. The new host-capability WARNING
needs both locale entries. ITEM_OVERLAP with kind=surface-guests may reuse generic localized text;
emit one unordered pair per uniquely resolved common host. It grants no collision exemption and
cannot make an otherwise blocked scene saveable.

Explicitly require Number.isFinite(guest.position.y) before the base-height tolerance comparison.
An expression such as Math.abs(NaN−topY)>tolerance is false and must never admit a malformed pure
engine input. Invalid Y is a hard support BLOCK, including for an unchanged saved relationship.

Skip STEP_STRADDLE only for SURFACE. Preserve local-floor/ceiling, room, opening-frame and structure
checks, existing floor overlap rules and cost behavior. Current shared scene/validation transports
need no DTO or schema expansion. Future08b mutations, guest-vs-wall-cabinet collisions and09 depth2
remain deferred; no special relaxation for AI origin.

### A7. Legacy/current-asset limits are accepted and must stay visible

The correction to parent S9 is necessary: source permits API-authored SURFACE scenes today. Local
zero counts justify the local continuation, not a live guarantee. Strict geometry can block an old
API-authored scene on a later save, while get still returns its validation result. Future live work
must inspect those records through its separately authorised procedure before rollout.

catalogFor currently selects the current validated asset rather than saved assetVersion. This
slice must neither silently rewrite saved Y nor claim asset-version-pinned validation. Auto-resnap
and complete host/guest movement behavior remain08b. No new owner choice is needed to implement
the existing policy with these accurately documented limits.

### A8. Test provenance and real API execution boundary

Use existing worker computeHeightMap on owned mesh fixtures for checked-in16×16 maps. Keep a pure
offline fixture generator/provenance and dimensions; the engine imports only JSON/test data, never
worker/glTF runtime dependencies. Assert real holes/uneven support exist in those fixtures rather
than assuming mesh labels imply raster properties. Existing worker raster is conservative, so some
geometric holes may be filled by triangle-AABB coverage; choose fixtures accordingly.

The isolated API test should use a dedicated config without standard global-setup.ts. That setup
upserts an admin and enables audit maintenance during teardown, neither required here. Reuse the
real application/helper with an ephemeral loopback listener, normal user, owned categories/rules/
products/Asset3D metadata and an existing vendor as read-only FK reference. No actual inert GLB URL
fetch, worker, seed/reset/migration/storage operation is required.

Runtime acceptance must prove valid save/get/check, version persistence, disable owned host rule
then unchanged-binding WARNING, changed/new binding BLOCK, invalid graphs and map/Y/footprint
failure through the real service. Cleanup must use captured owned IDs (including partial setup),
respect FK ordering and never mutate/delete the referenced existing vendor. Independently inspect
and approve actual config/runner/fixture cleanup before execution; source approval here is not
execution approval. Keep private traces/evidence and all existing catalogue/M8 services intact.

## Acceptance gate

With A1–A8 incorporated, implementation may proceed. Final Code, API/security and web baseline
reviews, relevant unit/type/lint/build checks and reviewed isolated API execution remain required
before local commit. No implementation or runtime pass is implied by this report.
