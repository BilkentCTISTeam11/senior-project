# CV2-09 — Recessed items: delivery index

Updated 2026-10-27. Owner requirement: recessed/built-in products must be **planned, not excluded**.
The [architect review C1–C16 and appended owner decisions D1–D8](CV2-09-architect-review.md) supersede
the 2026-10-24 proposal and both old combined drafts. All D1–D8 choices are approved; they are not
open questions. This index and the linked parts define the current specification, not runtime sign-off.

## 1. Reviewable parts and release order

| Part | Scope | Dependency/release boundary |
| --- | --- | --- |
| [09a1 — data/API, inert](CV2-09a1-recess-data-api.md) | `RECESS_ENABLED` gate, moderated depth/shape, host flag, single current-validated asset helper, additive DTOs/admin UI, null defaults | May land independently; no validator/editor/render behavior change while the gate is off; its migration still writes live rows at deploy (backup + owner go, see §4) |
| [09a2 — depth-1 engine](CV2-09a2-recess-engine.md) | Support/baseY, margin/clearance, pair/cap validation, cutout descriptors and `recessCutoutsByHost`, server parity | After a1; merges with the gate off; consumer placement waits for b1+b2 deployed and the gate turned on |
| [09b1 — store/editor UX](CV2-09b1-recess-editor.md) | Query-backed picker, preview, direct guest carry/replace/delete/load, notices, `recessSelectors.ts` store selector | After a2; merges with the gate off; ships with b2 in one release |
| [09b2 — render/shader](CV2-09b2-recess-render.md) | Rectangular colour/shadow discard, proxies, picking, pixel/resource evidence; consumes the a2 descriptors via the b1 selector only | Shares release with b1; merges with the gate off |
| [09d — tap/deck chain, deferred](CV2-09d-tap-deck-chain.md) | Reliable deck evidence, mountsOn/rename safety, restricted depth 2, transitive operations | Future separate data/engine review; does not block depth 1 |

09c front built-ins remains planned: oven/microwave/integrated dishwasher/fridge need named authored
slots in kitchen-unit models and a separate slot/front-panel spec after the CV2-05/A asset handoff.
No slot implementation or new data contract is authorised by this index.

**Activation gate (blocking for a2/b1/b2 merge order).** The API reads boolean env `RECESS_ENABLED`
(`bool.default(false)` in `apps/api/src/config/env.schema.ts`, the same pattern as `RATE_LIMIT_ENABLED`,
env.schema.ts:16; read through the global `AppConfigService`, which `ProductsService` and `DesignsService`
do not inject today, so both gain that constructor dependency in 09a1).
When false, the single resolver wiring (`designs.service.ts catalogFor`, `products.service.ts`
editorBatch/detail) returns `resolvedRecessDepth=0`, `recessEligible=false`, `recessPlacementReason=null`
for every product, whatever metadata is stored, so `validateScene`, the editor picker and the renderer
behave exactly as before. 09a1, 09a2, 09b1 and 09b2 merge with the flag off. The flag is turned on per
environment only after 09b1+09b2 are deployed there; turning it on is a **separate deploy / environment
change, done only with the owner's go**, and on live it needs a backup if recess metadata is written in
the same step. No
positive `recessDepth`, `recessOriginVerified` or `defaultRecessDepth` may be written to live data
before that step. A stale open tab after the switch gets the existing `base-height` BLOCK on
check/save until reload; this is accepted (D5, no snapshot). The mobile app uses the same web build
through its WebView URL (`apps/mobile/src/app/editor/[designId].tsx:110`), so no native ordering is needed.
Tests cover both gate states (09a1 §6, 09a2 §6, 09b1 §6, 09b2 §6). Only the three resolved fields are
gated: raw asset metadata and `acceptsRecessed` stay in the payloads and are inert, because the engine
reads them only for a positive-depth guest and none can exist while the resolved depth is 0.

The former [09a](CV2-09a-recess-engine-api-data.md) and [09b](CV2-09b-recess-editor-render.md) are
pointers only. Their deck heuristic and claimed closure are withdrawn, not inherited acceptance.

## 2. Approved product/data rules

- Derived mode: only SURFACE + resolved positive depth is recessed. Store parentItemId/world pose;
  no RECESSED_TOP/ON_GUEST enum, persisted mask or product-wide rimHeight. FLOOR/WALL ignore depth.
- Asset depth is model base to underside of supporting rim in normalized bottom-centre metres;
  null inherits, explicit 0 ordinary. Category default is **null at migration, including evye**.
  A later reversible 0.20 evye step needs real asset sampling and target-DB read-only preflight.
- Only an isCurrent && VALIDATED asset resolves recess metadata, obtained everywhere through the one
  helper `pickCurrentValidated(assets)` (09a1 §3); a non-current asset is never read by any path, not
  even for diagnosis. Raw asset recessDepth and product resolvedRecessDepth have distinct DTO names.
  Positive-depth admission requires authored rectangular flange shape. Round/oval products remain
  ordinary until a separate ellipse-mask follow-on; a bounding rectangle is not a flange proof.
- acceptsRecessed is independent of carriesItems, initially tezgah/mutfak-dolabi/lavabo-dolabi.
  Wall-mounted kitchen/vanity units cannot recess-host. Effective anchors remain CV2-07's union.
- Vendors edit depth only in ADMIN_REVIEW; admins edit VALIDATED with audit; approval/PATCH/promotion
  validate range/shape against measured bounds. Existing make-current metadata changes are accepted
  under narrow compatibility policy. Auto-validated tiers have admin-only depth.

**Pending owner confirmation (not owner-ratified).** C17-C21 are an architect audit addition made after
the owner's D1-D8. In particular `recessOriginVerified` (new `recess_origin_verified` Asset3D column plus an
admin attestation of the bottom-centre origin with an evidence note, required before any positive depth can
be approved or made current, plus the seed-track hash-bound normalization evidence it implies) is an
**extension of D2's moderation flow**, not an approved decision, and creates work for the seed owner. The
text stays in the spec (09a1 §2-§4 mark each piece "pending owner confirmation"); owner confirmation is
requested before 09a1 is dispatched. If declined, 09a1 drops the column, the attestation and the evidence
requirement, and `recessEligible` relies on current VALIDATED status + measured bounds only. The
orchestrator reports this to the owner together with the review verdict.
## 3. Approved engine/editor/render rules

One parentless FLOOR/WALL root only; no cross-unit spanning or depth 2. Guest footprint leaves 3 cm
on every host-local edge, depth<=support-height-2 cm and <guest height; baseY=topY-depth within 1 cm.
Use existing support maps/flatness/bounds fallback for original root top. Keep room/structure/
opening/floor/ceiling checks, existing surfaceHostOf strictness and saved identity baselines.
Two recessed footprints overlap → one BLOCK, no duplicate overlap WARNING. Ordinary guest over an
opening → one WARNING. A candidate making five openings is refused before commit; saved overflow
marks host+all recessed children; the renderer draws exactly the cutouts that a2's `recessCutoutsByHost`
returns (first four by ascending guest ID, decided in the engine, never in the renderer) and shows an explicit
limitation when its `overflow` flag is set.

Ownership of the saved-scene cutout feed: 09a2 owns the pure `recessCutoutsByHost`; 09b1 owns the
memoised store selector (`recessSelectors.ts`) that feeds it to the renderer; 09b2 only consumes both.

Rectangular mask inset 0.015 m, world XZ plus bounded vertical band; per-instance shader discard
and matching depth/distance shadow materials; proxies and CPU picking share the descriptor predicate.
Current validated geometry for recess participants (root+guest) is used in render/support/depth/masks;
visible drift is accepted and item.assetVersion is not rewritten. Versioned geometry/variants wait
for 05c. No new card badge or SURFACE height handle; conditional child-delete confirmation and light
undo remain. b1+b2 offer one atomic operation per accepted edit with no partial mutations.

No snapshot: capability downgrade warns for the unchanged saved binding, stale base-height blocks
check/save until supported load resnap; GET stays readable. Load adds no dirty/history/baseline
promotion. Saved SURFACE scenes may exist; the old “none can save” assumption is false.

**Taps:** ordinary CV2-08 guests on carrying worktop/vanity roots; the basin+tap E2E uses that root
for both. Do not require a special map/deck rule or tighten existing bounds fallback. Tap-on-sink,
kuvet fixture exceptions, mountsOn and transitive chain work move to 09d. The rejected heightMap/
full-height deck heuristic cannot prove a deck; no “deck closed” claim remains in active specs.

## 4. Evidence, ownership and limits

Each part names exact existing/proposed files and acceptance tests. 09a1 is behaviourally inert (gate
off); 09a2 requires
server/web parity; b2 requires real WebGL, pixel probes that fail without discard, screenshots,
stable warmed shader count and no material leak/per-frame allocations. Frame-time budget is
record-only first, numeric target after baseline. Native WebView stays **pending by default**.

Current code verified at df1673c: scene format packages/scene-schema/src/index.ts:186–198;
strict host resolution packages/scene-engine/src/surfaceBindings.ts:11; asset-selection divergence
apps/api/src/catalog/products.service.ts:229 vs apps/api/src/rooms/designs.service.ts:224;
render version selection apps/web/src/editor/three/PlacedItemMesh.tsx:56.
The four role-table origins are already bottom-centre; no missing-origin repair claim.

Seed/import code/data remain with the seed owner: tools/catalog-cv2/, packages/catalog-manifest/,
apps/worker/src/catalog/. Coordinate handoffs, do not edit those paths in these slices. No paid call,
new licence/dependency, live write/deploy/push/PR permission is added by this index. **Correction:** the
09a1 migration is not "no live write": deploying it writes live rows (new columns/CHECKs and
`accepts_recessed = true` on tezgah/mutfak-dolabi/lavabo-dolabi). It follows the standard rule: only via `main` +
`infra/deploy.sh origin/main`, after a manual backup, with the owner's go; it is inert while the gate is off.
The later evye default step and the gate switch each need their own owner go. Docs-only update: no code,
DB/server/network/test runtime, commit or stash action. Future isolated acceptance uses reviewed
owned fixtures on keyif_catalog_e2e/API3101/web5274/Redis6/keyif-catalog, preserving existing services.
