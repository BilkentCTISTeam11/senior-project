# CV2-09b — Recessed editor placement, cutouts and tap chains

Date: 2026-10-27. Status: concrete draft for independent architect/owner review; not implementation approval.
Verified source HEAD: `1b79b4e`. Requires `CV2-09a-recess-engine-api-data.md` contract and closed
D1–D6 decisions. Parent `CV2-09-recessed-items.md` §6 is binding. CV2-09c remains planned separately.
This task delivers specs only: no code change, DB/server/network operation, commit or stash.

## 1. Goal and verified starting point

Place sink and hob in a kitchen worktop, and inset basin with a deck tap in a vanity. Show the bowl
through the host, preserve contact/shadows through move/rotate/replace/load, and make chain edits
one reversible action. Countertop basins and ordinary top placement retain CV2-08 UX.

| Verified current implementation | Source (repository-relative file:line) | 09b impact |
| --- | --- | --- |
| Picker filters parentless FLOOR/WALL carriesItems hosts | `apps/web/src/editor/editor.store.ts:524`, `:554` | Guest-specific eligibility and restricted depth-2 candidate list |
| Support wrapper writes surfaceGuestBase(topY) | `apps/web/src/editor/editor.store.ts:532`, `:549` | Shared 09a result baseY; no duplicated recess calculation |
| Spot's y is also used as ray plane | `packages/scene-engine/src/surfacePlacement.ts:61`, `:166` | Separate topY from recessed baseY |
| Replacement checks only direct children with carriesItems | `apps/web/src/editor/editor.store.ts:1185` | Validate complete affected chain atomically |
| Delete removes target and direct children | `apps/web/src/editor/editor.store.ts:1352` | Remove transitive descendants and light references |
| Current metadata maps by product ID, renderer prefers saved version URL | `apps/web/src/editor/editor.store.ts:359`; `apps/web/src/editor/three/PlacedItemMesh.tsx:56` | D6 is a shipping gate |
| Per-instance clone traverses materials, keeps colour animation and light behavior | `apps/web/src/editor/three/PlacedItemMesh.tsx:598`, `:620` | Compose discard hook with existing material behavior |
| Proxy has both simple and six-material box branches | `apps/web/src/editor/three/PlacedItemMesh.tsx:705`, `:717` | Patch all host branches and shadow passes |
| SURFACE drag routes through moveSurfaceGuest | `apps/web/src/editor/three/PlacedItemMesh.tsx:1049` | Shared top plane, margins, depth and siblings |
| Ortho/perspective canvas remounts | `apps/web/src/editor/three/Viewport.tsx:178`, `:184` | Recreate uniforms from scene, not mount history |
| Existing host picking fix disables invisible selection-ring raycast | `apps/web/src/editor/three/PlacedItemMesh.tsx:731`; `apps/web/src/editor/three/surfaceGuestPicking.test.tsx` | Preserve host/guest pointer regression |

Prior 08b acceptance is in `CV2-08b-validation.md` (final isolated 2/2 desktop/mobile and full
checks). That historical evidence does not verify shaders, depth-2 behavior or native WebView here.

## 2. Allowed implementation files and delivery boundary

Future allowlist: `apps/web/src/editor/{editor.store.ts,editor.api.ts,SurfacePlacementUI.tsx,
EditorPage.tsx}`, relevant `three/{PlacedItemMesh,SurfacePicker,Viewport,MountSwitch}.tsx`, focused
new cutout-material helper and tests, affected catalogue sheet labels, TR/EN localization, store/
component/R3F tests and `apps/web/e2e/recessed-placement.spec.ts`; docs validation evidence.
Use existing light-shadow refresh utility; extend only if required and cover it with tests.
Engine policy/query/graph/cutout descriptors belong to 09a. If an engine gap appears, amend 09a
through review rather than copying a different geometry rule into web. No new API, migration,
dependency, native shell feature or catalogue asset production in 09b.

Do not touch `tools/catalog-cv2/`, `packages/catalog-manifest/`, `apps/worker/src/catalog/`, shared
services/panes or another worktree. Fixture assets are owned procedural test resources or supplied
by the asset owner with provenance; their production/import is a separate handoff.

## 3. Data/API contract consumed by editor

Use 09a's resolved `recessDepth`, `acceptsRecessed`, `mountsOn`, exact geometry asset identity,
shared query `{topY, baseY, kind, cutout}` and stable failure reasons. Saved item stays SURFACE +
parentItemId, world position, rotationY, assetVersion and variantId; no `RECESSED_TOP`/`ON_GUEST`
property or arbitrary client cutout polygon. Masks are derived each time, never persisted/uploaded.
No cost or bundle pricing change. Server remains authoritative on check/save.

D6 must settle one model/geometry resolution policy before implementation: render, support height,
footprint, depth and masks must refer to the same asset. Never combine saved-version GLB with a
current-version bowl/depth and describe it as compatible. If item-keyed resolution is chosen, 09a
must first revise its product-ID-only geometry map and expose required versioned bounds/maps/depth.
Variant changes that select geometry must use that same policy; colour-only variants retain tint.

## 4. Shared engine rules used by UI

UI never guesses depth, flattens host maps or authorizes a new graph. Call 09a for host eligibility,
full-footprint support, 3 cm margin on every host-local edge, clearance and 1 cm base tolerance,
same-host recessed overlap BLOCK, ordinary-over-opening WARNING, tap deck support and mask cap.
Recessed base = topY - depth; pointer rays intersect topY. Tap-on-basin topY comes from the actual
basin map at its recessed world base, not the root worktop bounds. Fixture taps also pass
09a's independent deck-plane check; local flatness over a bowl bottom is not deck evidence. An ordinary worktop-mounted tap
keeps the worktop as parent. Floor release is only offered when effective anchors allow it.

Root FLOOR/WALL → recessed SURFACE evye/lavabo → SURFACE batarya is the only depth-2 chain.
Root → hob has no children. WALL kitchen/vanity recess roots are rejected. No third level or
spanning units. Carry/relevel/descendants use shared graph utilities with cycle/duplicate detection.

## 5. Editor UX and atomic operations

- **Entry:** use existing SURFACE picker for add, repick, compatible replacement and bundle paths.
  Recessed product highlights only recess-capable valid hosts; tap highlights valid deck hosts plus
  supported ordinary root surfaces. Each listed host has a deterministic valid unoccupied spot:
  centre then fixed cell order, filtered by complete recess/deck/pair rules. No floor fallback for
  SURFACE-only products. If no spot exists, retain catalogue and explain the actual reason.
- **Preview:** show model at shared baseY, highlight active host using existing outline; host
  materials are not tinted. Proposed opening is visible only on the active preview host. Cancel,
  switching sheet/mode, failed placement and unmount remove preview masks immediately without
  touching history/dirty/baseline. Keyboard and touch host lists equal the highlighted list.
- **Interaction:** preserve pointerup-only touch selection, orbit/pinch behavior, arrows/Enter/Escape,
  status announcements, focused-button Enter handling and 44 px controls. Keep banner copy concrete:
  TR examples “Gömme yerleşim için uygun yüzey yok”, “Kenardan en az 3 cm uzaklaştırın”, “Bataryayı
  haznenin dışındaki düz kenara yerleştirin”; EN equivalents. Do not expose task IDs/shader terms.
- **Drag/rotate:** retain initial grab offset. Clamp in host-local space with recess margin, then
  query support and siblings. Re-parent preserves world rotation. Unsupported preview retains last
  valid placement and reason. Rotation that invalidates any descendant is refused. Dragging sink
  carries its tap; dragging root carries sink/hob and tap exactly once. One final drag history entry,
  no transient commits/baseline promotion. Reparent a sink only if its tap remains supported.
- **Move/mount/room:** root translation, rotation, height/wall switch, raised-floor settle and room
  relevel transform all descendants parent-first. Switching kitchen/vanity root to WALL with recessed
  children is refused atomically with explanation (never detach/drop silently). Preserve normal
  wall shelf guest behavior. Existing scene history relevel also visits complete chains.
- **Replace:** build proposed complete scene; preserve IDs/relationships where valid, recompute
  parent support then descendants. Reject entire change for lost recess capability, wrong tap host,
  depth/height/footprint/mask capacity failure or unknown graph; no partial mutation/product-cache
  update/history on refusal. Replacing sink by countertop basin cannot keep its depth-2 tap; refuse
  and explain. Replacing root/sink/hob changes mask in the same accepted commit. Catalogue stays
  open with notice on refusal. Explicit separate delete/rebind can resolve an incompatible chain.
- **Delete:** both toolbar and Delete/Backspace use the existing in-app confirmation. Count all
  descendants once; confirming root removes sink/hob/taps, confirming sink removes sink+tap, deleting
  tap leaves sink. One undo restores exact items, positions, metadata references and lights. Clear
  selection/hover if any removed descendant was selected/hovered. Escape cancels with focus restored.
- **Load/save:** derive trusted baseline from raw saved scene before any resnap; parent-first relevel
  only completely supported unambiguous chains. Unsupported chains stay saved with validation issues;
  no fabricated host, guessed depth, partial repair, dirty/history entry or silent server rewrite.
  Baseline refresh only from authoritative returned scene after save. Apply D5's approved policy to
  changed metadata; do not invent a broad legacy geometry exemption. Save/reload must show no drift.
- **Bundles/variants:** bundle add is all-or-nothing and resolves host ancestors before children,
  independent of member order. Authored SURFACE Y is ignored in favor of shared baseY. If relationship
  inference is ambiguous, refuse rather than choosing the first overlapping member. Use existing
  bundle API; adding new authored parent-reference fields needs separate review. Geometry-affecting
  variants revalidate whole affected chain; colour variants preserve masks/tint behavior.

## 6. Cutout rendering contract

Use the parent R3 shader-discard approach; no stencil, CSG, clipping planes, mesh rewrite or new
third-party dependency. Consume 09a descriptors: up to four oriented world-XZ rectangles, each
inset 0.015 m inside the recessed footprint, individual y band top-depth-0.001 to top+0.001.
Rim covers cut edge; full footprint remains the engine's conservative recess-pair exclusion.

- Patch every material of each **host instance**, preserving prior onBeforeCompile/cache-key hooks,
  texture/alpha/tint/glow behavior. Clone material arrays and per-mesh customDepthMaterial /
  customDistanceMaterial. Never mutate useGLTF cache/shared materials or another copy's uniforms.
- Vertex shader supplies actual world position after applicable mesh transforms; fragment shader
  transforms XZ into each rectangle's local axes and discards only inside rectangle **and** y band.
  Correct for nested GLTF transforms, host translation/rotation and renderer shadow transforms;
  do not treat item-local coordinates as world coordinates. Reject unsupported material shader
  types visibly during review; no silent uncut bowl acceptance.
- Fixed-size uniforms and fixed-loop shader source, constant helper program-cache signature composed
  with existing signature. Count/positions/depth change uniforms, not shader source/recompilation.
  Each material gets instance-owned uniform objects. No unbounded mask count/arrays/allocations per
  animation frame. Stable ID ordering prevents reorder flicker; the fifth placement is blocked
  under D4, never silently omitted. Saved unsupported >4 cases show validation and an explicit
  rendering limitation; D4 must settle their fail-visible handling before runtime acceptance.
- Same discard on MeshDepthMaterial and MeshDistanceMaterial so directional/spot/point shadows show
  holes; request existing static lamp shadow refresh when masks/positions change and invalidate
  demand-render canvas. CPU unit assertions alone do not verify actual shader compilation.
- Apply to loaded model and both loading/error/no-model Proxy branches, including six face materials.
  Rebuild instance resources on GLTF/material/canvas remount; dispose only owned cloned materials,
  never shared textures/geometry. Removal/cancel/load/undo clears stale masks. Ortho, perspective,
  read-only and walkthrough all derive identical masks; mode changes never change stored scene.
- Shader discard does not change CPU raycast. Host-pick continues using shared top-plane testing;
  selection/drag ray hits inside a rendered opening must not swallow the sink/tap behind the hidden
  host triangles. Filter discarded host intersections with the same descriptor predicate while
  retaining host selection on intact top/side. Touch proxy picking must receive equivalent filtering.
  Preserve the existing non-raycasting invisible SelectionRing fix and 08b host-drag regression.

## 7. Validation and test plan

Tests below are required future work, not results from this docs pass.

1. Store unit tests using real shared validator: deferred add/cancel/refusal, margin/depth/recess
   overlap, two holes, tap deck vs flat-bottom bowl/tub and high-feature host refusal; ordinary basin/hob alternatives; no map deck refusal;
   host+sink+tap move/rotate/reparent/room relevel in shuffled order; cycle/duplicates safely refuse;
   replacement/mount refusal atomic; descendant delete/light cleanup; one undo/redo; bundle ordering/
   ambiguity; load/save baseline and metadata decision; geometry variant change.
2. Component/input/R3F tests: keyboard/touch parity, reason notices, modal focus/count, parent selection
   through cutout, intact top drag still carries chain and tap remains selectable; picker cancel
   removes preview mask; no regression in `surfaceGuestPicking.test.tsx` and pointer guards.
3. Shader/helper tests: rotated/nested coordinate predicates and y edges, arrays of materials, four
   independent masks, two instances sharing GLTF, cloned shadow passes, stable cache key across
   uniform changes, inherited hooks preserved, dispose/remount/undo cleanup. Compile actual shaders
   in a browser; snapshots of shader strings alone are insufficient.
4. Isolated browser+API E2E: owned worktop, sink, hob, floor vanity, inset basin and tap; true bowl/deck
   geometry and rasterized map, not only flat boxes. Place two openings, reject overlaps/edge/spanning/
   wall vanity; tap deck success and bowl failure; move/rotate root and sink, replace compatible host,
   refuse incompatible replacement, delete cascade+undo, API save/reload no drift or dirty flag.
   Include old ordinary top guest regression and metadata/asset policy fixtures.
5. Visual evidence: above shows open bowl/two holes and intact rim/top, below shows correct bounded
   discard without eating cabinet outside band, shadow side shows open shadow; repeat rotated host,
   two host instances, tinted variant, proxy-loading/error, ortho remount, cancel/undo and walkthrough.
   Desktop + mobile browser emulation and actual mobile WebView are separate evidence requirements;
   do not label Playwright mobile emulation native WebView verification.
6. Performance: record device/browser, scene size, host/material/mask counts, shader program count
   before/after add/move/delete/remount and frame-time comparison with/without masks. Repeated drag
   must not compile a new program per move or leak materials. Native budget/target device is D7.

Run shared build, engine/web typecheck, impacted full engine/web suites and lint; API contract
suite/OpenAPI parity remains 09a responsibility. Independent code + web/render review required,
API/security reviewer checks parity/baseline if integration changes server assumptions.
Any actual acceptance runner must first be inspected/reviewed, use API3101/web5274,
keyif_catalog_e2e/Redis6/keyif-catalog only, uniquely owned fixture ledger/cleanup and before/after
counts; preserve/restore bucket CORS if boot changes it. Never reset/seed shared DBs or operate
existing API3100/web5273/M8/owner SSH services. No execution under this docs-only assignment.

## 8. Acceptance criteria

- Approved 09a data contract and owner gates are settled; server and editor agree on baseY, graph,
  assets and validation for every test fixture. No floor fallback or guessed depth.
- Two cutouts render correctly on one host and only that instance; all relevant colour/depth/distance
  passes, proxy states and canvas modes show consistent bounded holes. Native WebView evidence is
  recorded, or acceptance remains pending explicitly.
- Root/sink/tap transforms, replacement and deletion are transitive, atomic and undoable once; pointer
  behavior and ordinary CV2-08 support remain correct. Save/reload does not drift or trust proposed
  baselines. No new dirty state from supported load resnap.
- Checks and reviewed isolated acceptance pass with recorded logs/screenshots; no unverified test,
  native, render or performance claim. No commit/push/PR/deploy is part of this spec-writing task.

## 9. Out of scope and open owner decisions

Out of scope: 09c front built-ins/slots/front-panel masks (remain planned after host models exist),
nonrectangular custom cutouts, structural/plumbing design, new paid models/assets/import tooling,
editing original GLBs, material-library redesign, native AR/USDZ hole export and Blender/offline
render parity. If exports must show the cutouts, that is an explicit follow-on contract, not an
assumed property of browser-only shader hooks.

Shared decisions D1–D6 are listed in 09a: sink default/zero override, vendor moderation, measured
deck requirement, fifth-opening policy, trusted metadata-change compatibility, and pinned/current
asset alignment. These block final implementation acceptance, not planning of recessed items.

**D7 — native acceptance target/performance budget:** identify available supported iOS/Android WebView
versions/device and acceptable frame-time regression for this bounded shader. Proposed: establish
baseline and repeat identical camera path before/after four holes; owner/reviewer sets numeric
budget from that evidence before performance sign-off. No device/budget was supplied in parent.

## Review record (2026-10-27)

Independent Software Architect reviewed both drafts. The flat-bottom bowl/tub false-support finding
was fixed by the independent deck-plane requirement in 09a §4.4/D3 and the corresponding 09b rule;
the architect re-read these revisions and closed that finding. Drafts are suitable for review;
open owner decisions remain implementation gates. No runtime/test/visual acceptance is claimed.
This docs pass checked explicit source-reference paths/line bounds and whitespace only; no code,
DB/server/network, commit or stash action was performed.
