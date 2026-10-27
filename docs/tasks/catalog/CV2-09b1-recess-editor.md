# CV2-09b1 — Depth-1 store and editor UX

Date: 2026-10-27. Approved C1–C16/D1–D8 applied; source verified at `df1673c`.
Depends on 09a1/09a2. Must release together with [09b2](CV2-09b2-recess-render.md): do not expose a
recess picker while the host still covers the bowl. See [index](CV2-09-recessed-items.md).
Enforced, not only stated: 09b1 merges with the API `RECESS_ENABLED` gate off (index §1), so the server returns
`recessEligible=false` and no picker is reachable until b1+b2 are both deployed and the owner-approved gate
switch happens.

## 1. Scope and verified integration points (C2, C13, C14)

Depth-1 add/repick/drag/rotate/replace/delete, atomic carry of direct guests, load resnap and ordinary
tap-on-worktop placement. No tap-on-sink or deck support. New paths use 09a2 scene-aware queries;
existing surfaceHostOf remains strict and unchanged, callers index their actual scene array or
canonicalize unique IDs. Unknown-product nodes break relations; duplicates/cycles are refused.

Verified in apps/web/src/editor/editor.store.ts: dimsOf :359; hostEligible :524; supportGuest :532;
candidates :554; requestRemoveItem :726; load :777; replaceItem :1139; setItemAnchor :1284;
removeItem :1352; setVariant :1375. surfaceSpot/surfaceRayHit live in
packages/scene-engine/src/surfacePlacement.ts:68/:151; the latter currently uses spot.position.y
as a ray plane (:166). It must not use recessed baseY as that plane. Current setItemAnchor's nested
refusal is specifically the SURFACE branch (:1293–1298); preserve it rather than claiming it already
blocks every mount transition.

## 2. Data/geometry and placement actions (C5, C9; D6)

Use server-derived recessEligible plus resolvedRecessDepth/recessPlacementReason and currentValidatedAsset from 09a1, shared ProductDims
and query from 09a2. For active recess participants (positive-depth SURFACE guest and its root),
render/support/depth/masks use the same strict-current asset selection. Build the same participant
geometry in dimsOf and preview/query code, as an explicit per-query override passed to the 09a2 queries:
`dimsOf`/`ProductDims` stay keyed by productId with today's geometry for ordinary use, and a root's
strict-current geometry is never merged into that shared map (09a2 §2; the only difference is a root with no
current asset, which uses listing size in the recess path); legacy fallback asset cannot substitute when current is
missing. Hydrate authoritative editor batch geometry before adding from a card. No positive request with missing current geometry may be treated as a successful ordinary
placement. FLOOR/WALL items ignore their own depth. A root without current model uses listing-size
proxy consistently with server.

D6 accepts visible drift when catalogue current geometry changes; do not rewrite item.assetVersion.
Geometry/version-keyed payloads and ProductVariant asset links are 05c follow-on; current colour/
texture changes only retain tint tests, no fictitious geometry-variant acceptance requirement.
Touch/mobile uses the same **primary currentValidatedAsset.glbUrl** for recess participants as
desktop. mapMobileAssetUrls (editor.api.ts:108) must not replace that field with mobileGlbUrl or fall
back to legacy/pinned assets; derivative geometry equivalence is not established here. Keep legacy
touch mapping for ordinary items. Test missing/current/mobile URLs and metadata/primary parity.
Costs, effective anchors, ordinary product placement remain unchanged.

- Add/repick: defer mutation until selection. Recess guests list only one-root candidates passing
  margin/support/clearance/pair/cap checks. Replace the old surfaceSpot check for recess guests with
  a **new query-backed deterministic spot search** (amended after the 09b1 code/web review, R1/R2: the original
  centre-then-row-major-16x16 rule locked a valid sink in place and offered no second sink on a 2 m worktop). Host-local
  probes, in order, first placeable wins: (1) the guest's own current pose when it already stands on this root;
  (2) the root centre; (3) positions flush beside each sibling (at most 3, ascending id, 8 probes each, 1.5 cm gap),
  then on the sibling's row/column and the centre line; (4) the 4 corners and 4 edge midpoints flush with the 3 cm
  margin; (5) a ~5 cm fallback grid (16..48 cells per axis) ordered by distance from the centre, then row, column.
  Sibling footprints are precomputed once; the cheap overlap and `recessGeometry` filters run first and the full
  `recessPlacement` confirms; the result is independent of `scene.items` order; same rotation convention. Cached keyboard/touch/highlight host list must contain
  exactly hosts with a valid placeable spot. Rank by camera-target distance, tie by ID as CV2-08.
- Pointer-down grab-offset plane (`PlacedItemMesh.tsx:974`) and move ray both use physical topY (C20); preview uses baseY=topY-depth. Clamp in host-local axes with 3 cm
  margin, then recheck complete candidate against siblings and four-opening cap. Reparent keeps
  world rotation; retain pointer-down offset and last valid position. No per-frame validateScene;
  cache candidates once on entry/drag start, query only hovered/affected candidate. Preview masks
  belong only to active host, cancel/mode/sheet exit removes them without history/dirty changes.
- Refuse the candidate that would make five openings before commit; UUID sorting never ejects an
  existing sink. Move within the same root preserves count. Lower-UUID newcomer regression required.
- Rotation/move/replacement builds the full proposed scene, carries direct ordinary/recessed children
  once, relevels them using shared queries and refuses the whole operation if recess geometry fails.
  No partial scene/product-cache/history update on refusal. Root translation/rotation, raised-floor
  movement, wall/height changes and setRoom relevel use the existing carry pipeline with depth-aware
  support; no new transitive traversal. Wall kitchen/vanity with recessed children refuses atomically.
- Replacement keeps guest parent/current anchor where permitted, rechecks its depth/shape/current
  geometry and all direct children; host replacement needs appropriate capability per guest (ordinary
  carriesItems vs recessed acceptsRecessed), not a blanket carriesItems guard. Catalogue remains open
  with reason on refusal. Accepted replacement changes masks and scene in one commit.
- Bundles: all-or-nothing, infer a unique fellow root host from authored XZ offsets using the same
  candidate rules, independent of member order; ignore SURFACE offsetY, inherit root rotation.
  Ambiguous/no host or nested member refuses. No new API parent-reference fields, no depth-2 bundle.

## 3. Mount, delete, notices and accessibility (C10, C14)

No SURFACE height handle, including recessed guests. MountSwitch/setItemAnchor retain the existing
nested refusal for any item **entering SURFACE** with children; no generic nesting through repick.
Offer/enable SURFACE repick only when a valid spot exists. FLOOR/WALL release is available only if
effective anchors permit it, clears parentItemId and uses existing wall/floor settle behavior;
validate carried direct guests and refuse invalid recess roots rather than drop them. No invented
all-anchor nested refusal that would regress ordinary CV2-08 carrying hosts.

Delete stays immediate for a leaf (including a tap). requestRemoveItem asks once **only when at
least one child/descendant exists**; in this depth-1 slice those are direct guests. Both toolbar and
Delete/Backspace call it. Confirm removes root+guests and relevant light entries in one undo; undo
restores them exactly. Clear removed child selection/hover too; Escape and focus trap/restoration
remain. Sink deletion never deletes a tap whose parent is the vanity/worktop: they are siblings.

Use the full new reason/key table in 09a2 §3. Add one explicit pure notice mapper in new
recessNotices.ts, tested for every reason: editor.recess.reasons.{depth,shape,margin,clearance,
hostDisabled,wallHost,overlap,size,limit}; base-height maps editor.recess.reasons.height;
geometry/footprint/no-support/hole/uneven map editor.recess.reasons.support; graph missing/unknown/
ambiguous/self/invalid host maps existing editor.surface.nested or new editor.recess.reasons.host
as appropriate. Same mapper serves picker/refusal and validation UI via existing issueText in issues.ts:5. Capability downgrade and
ITEM_OVERLAP keep their existing issue keys; don't add IssueCode. TR/EN text explains corrective
steps (e.g. “Kenardan en az 3 cm uzaklaştırın”), never raw reason strings/task IDs/shader jargon.
Keep visible saved-overflow limitation text from 09b2 distinct from generic no-host notice.

Preserve CV2-08 pointerup-only touch, orbit/pinch passing, arrows/Enter/Escape, role=status, focused
button/link/radio Enter behavior, >=44px controls and walkthrough refusal. Banner confirms tap-picked
host; no implicit placement on pointerdown. Card hint remains anchorType===SURFACE; no recess badge.

## 4. Compatibility and tap boundary (C1, C1a, C8; D3, D5)

Tap is an ordinary CV2-08 guest on tezgah/mutfak-dolabi/lavabo-dolabi where carriesItems and support
allow. Inset basin with tap E2E places **both on vanity**, not tap on basin. Ordinary tap over an
opening warns once; no deck proof or bowl-rejection guarantee is claimed. Bounds fallback on vanity
remains valid; do not require a heightMap on ordinary taps. No special kuvet/mountsOn override.

Load takes baseline from raw persisted scene, relevels supported depth-1 guests from root support
without dirty/history entry, preserves unsupported saved positions with issues. Baseline promotion
only on authoritative save, never proposed scene/undo/transient frames. Capability downgrade warns
for same saved identity; stale metadata base-height blocks save until relevel; no snapshot/blanket
geometry grandfathering. Check/save stays authoritative and GET readable. Existing SURFACE scenes
may exist; no unconditional compatibility claim. setRoom/history relevel uses the same policy.

## 5. Exact implementation files

Existing:
- apps/web/src/editor/editor.store.ts; apps/web/src/editor/editor.api.ts;
  apps/web/src/editor/issues.ts;
  apps/web/src/editor/SurfacePlacementUI.tsx; apps/web/src/editor/EditorPage.tsx.
- apps/web/src/editor/three/SurfacePicker.tsx; apps/web/src/editor/three/MountSwitch.tsx;
  apps/web/src/editor/three/PlacedItemMesh.tsx (toolbar/drag integration only; coordinate with 09b2).
- apps/web/src/editor/sheets/CatalogSheet.tsx; apps/web/src/i18n/locales/tr.json;
  apps/web/src/i18n/locales/en.json.
- apps/web/src/editor/editor.surface.test.ts; apps/web/src/editor/surfacePlacement.test.ts;
  apps/web/src/editor/SurfacePlacementUI.test.tsx; apps/web/src/editor/SurfacePlacementI18n.test.tsx;
  apps/web/src/editor/three/surfacePickGuards.test.tsx;
  apps/web/src/editor/three/surfacePointer.test.ts;
  apps/web/src/editor/three/surfaceGuestPicking.test.tsx.
New proposed: apps/web/src/editor/recessNotices.ts; apps/web/src/editor/recessNotices.test.ts; apps/web/src/editor/issues.test.ts (new);
apps/web/src/editor/editor.recess.test.ts; apps/web/e2e/recessed-placement.spec.ts.
`apps/web/src/editor/recessSelectors.ts` (+ `recessSelectors.test.ts`): memoised store selector that feeds the
saved/read-only/walkthrough/undo scene through 09a2's `recessCutoutsByHost` to `PlacedItemMesh`; **owned by
09b1**, consumed by 09b2 (which must not add its own sorting, slicing or policy). Add it to the 09b1 allowlist
and coordinate the `PlacedItemMesh.tsx` touch with 09b2.
**09b1 duties from the 09a2 review (F5):**
1. `recessSelectors.ts` calls `recessCutoutsByHost(scene, dims, room.floorPolygon, recessRootGeometryMapOf(products))` (the 09a2 signature has
   `polygon` and the per-query `rootGeometry`); the same override map is passed to `recessPlacement` and `validateEditorScene`.
2. `supportGuest` (`editor.store.ts` ~:539) still uses `itemSurfaceSupport` and `surfaceGuestBase(result.topY)` with no depth and the shared
   geometry; it must become recess-aware (load resnap, drag, commit), otherwise with the gate on a saved recessed sink is resnapped to the
   ordinary top and blocked with `base-height`. Inert today only because the gate is off.
3. `surfaceSpot` does not avoid existing sinks (a second sink gets the first sink's centre); every recess spot must be followed by
   `recessPlacement`, which owns the four-opening cap and the pair rules.
4. For a recess root the `hostDims` given to `surfaceSpot`/`clampSurfaceGuest` must be `withRootGeometry(dims, override)` so a root with no
   current asset matches the server.
5. The issue UI groups stacked `recess-overlap` BLOCKs per host and expects several BLOCKs per guest; the editor builds its per-query
   override map lazily or memoised per `products` identity (it doubles an allocation on the drag path today).
Engine/query changes remain 09a2, metadata definitions 09a1; no new backend/schema/seed/dependency.

## 6. Acceptance tests and out of scope

Real shared validator store tests: deferred add/cancel, rejected margin/shape/clearance/cap/spanning/
wall-root/overlap, deterministic host list vs keyboard/touch, baseY vs ray topY, offsets/reparent,
ordinary top-guest bounds fallback, sink/hob siblings, vanity+basin+ordinary tap, one warning on tap
above opening; nested/duplicate/unknown-product rejection and cloned-item reference handling.
Root/guest move/rotate/height/raised floor/room relevel, host+guest replacement success/refusal atomic,
all-or-nothing bundles, no partial products/history, one drag undo/redo. Capacity test new ID sorts
before existing children. Conditional confirm, immediate leaf delete, light restoration/child focus.
Load/current metadata and no-current parity, raw baseline retained, save/reload no drift/dirty flag,
old saved capability warning and stale-client save BLOCK. Colour-variant tint regression only.
Gate (S-01): no recess picker, candidate host list, preview mask or recess placement path is reachable with
the gate off (store tests with server fields `resolvedRecessDepth=0`, `recessEligible=false`; also with a
catalogue payload that still carries populated raw metadata); gate on: the tests above. Selector (S-03):
`recessSelectors` returns exactly `recessCutoutsByHost` for a saved scene, is stable under shuffled item order
and memoises on unchanged scenes. Parity (S-02): web `dimsOf` is one cell of the
(current | newest-validated-only | none) x (rule default null | positive) matrix in 09a2 §6.
Run full web/engine impacted suites, builds/typechecks/lint; integration with 09b2 render tests is a
shared release gate. Desktop+mobile Playwright on owned worktop/sink/hob/rectangular basin/vanity/
ordinary tap fixtures saves through real API and reloads; do not depend on seed product presence.

Out of scope: shader implementation (09b2), deck/tap-on-sink/kuvet/transitive chains (09d), versioned
geometry/variants (05c), front slots (09c), height handles/new badges/paid services/import production.
Native WebView remains pending by default. Runtime checks and isolated-stack actions require reviewed
harness; no such action or commit is part of this docs update.
