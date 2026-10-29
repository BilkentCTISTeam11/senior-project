# CV2-09b2 — Rectangular cutout shaders and picking

Date: 2026-10-27. Implements approved C2/C9–C12/C15–C16 and D4/D6–D8; source `df1673c` checked.
Requires 09a2 descriptors and [09b1](CV2-09b1-recess-editor.md); release both together. Merges with the API
`RECESS_ENABLED` gate off (index §1): with the gate off no mask descriptor exists and the renderer behaves as
before. b2 **consumes** `recessCutoutsByHost` (09a2, owner of the function and the first-four rule) through the
`recessSelectors.ts` store selector (09b1, owner); it owns neither and does no policy logic.

## 1. Scope and current code

Show depth-1 rectangular openings without editing host GLB, heightMap or stored scene. Shader discard
only: no stencil, clipping planes, CSG or dependency. Includes loaded/error/loading/no-model proxies,
colour/depth/distance passes, preview and CPU raycast filtering. No deck or depth-2 implementation.

Verified apps/web/src/editor/three/PlacedItemMesh.tsx: PlacedItemMesh :45 prefers saved version URL
at :56; Model :585 clones scene/per-instance materials at :598/:620; Proxy :678 has simple box :705
and six-material box :717; SelectionRing :731 has its invisible-parent raycast disabled at :747. Preserve
that fix and surfaceGuestPicking.test.tsx. Viewport.tsx:178/:184 remounts Canvas for ortho/perspective.
requestLampShadowRefresh exists in three/lampShadows.ts:8 and is called at PlacedItemMesh.tsx:641.

## 2. Geometry, shape and capacity policy (C9, C11, C12; D4, D6, D8)

Participants are positive-depth SURFACE guests and their direct roots, including active preview.
Use the same currentValidatedAsset selected by 09a1/09a2 for model URL, dimensions, map and depth;
never the pinned assetVersion URL for these items. The additive strict-current field avoids legacy
asset fallback ambiguity. A root without current GLB uses a listing-size proxy; positive-depth
guest without current asset fails validation. Other items keep existing pinned URL selection.
Touch and desktop both use the primary currentValidatedAsset.glbUrl; no unproven mobile derivative
or legacy/pinned fallback for a recess participant. Test mapMobileAssetUrls integration in 09b1.
Visible drift when current model changes is accepted; do not rewrite item.assetVersion. No geometry-
variant switching until 05c; retain existing colour/texture behavior and tint-preservation tests.

Descriptors from 09a2 are world-XZ oriented rectangles, guest-local 0.015 m inset, y band
[topY-depth-0.001, topY+0.001], fixed at most four. No independent renderer reconstruction of policy.
Only authored rectangular flange products receive positive depth. Round/oval/rounded-corner flanges
that cannot cover the rectangle stay ordinary; never render a larger rectangular opening as an
accepted approximation. Visual regression includes a rounded-corner sink refused for positive depth
and a proper rectangular inset basin (fixtures in §6; "refused" means the product's `recessShape` is null,
which is testable; a rounded sink wrongly authored as RECTANGLE is a moderation risk, 09a1 §4, not a render
test). Ellipse/polygon predicate and admission are follow-ons.

Candidate capacity blocks before any store commit. For crafted/saved >4: validation marks root and
**all** positive-depth children with cutout-limit; draw exactly the `cutouts` returned by
`recessCutoutsByHost`; the renderer never sorts or slices; show the TR/EN explicit limitation when `overflow`
is true in the existing issue/notice UI (“Bu yüzeyde en fazla 4 açıklık
gösterilebilir”). Do not silently claim all bowls are visible. No ID-sort eviction during normal add.

## 3. Material and lifecycle contract

- Clone every host mesh material (including arrays) per instance; own each uniform object. Capture
  original callbacks before cloning (Three Material.clone does not guarantee callback preservation);
  preserve existing hooks/cache signature, textures, alpha, colour transitions/glow. Never mutate cached
  useGLTF material/geometry/texture or another host's masks. Unsupported material types fail visibly
  with an explicit rendering issue/refusal; no accepted image with an uncut bowl.
- Generate an explicit world-position varying independent of Three conditional worldPosition
  defines; vertex stage passes actual transformed world position through nested GLTF transforms.
  Fragment predicate uses descriptor XZ local rotation and y band, discards only their intersection.
  CPU predicate and uniform constants come from 09a2's pure recessMaskContainsPoint/descriptor
  contract. Cover exact band edges/inset boundary/rotated roots with one shared truth-table test;
  GLSL translation must agree, no alternate epsilon in web.
- Fixed-size arrays/fixed loop and constant cutout cache signature composed with prior hook key.
  Count/pose changes update uniforms, not shader source/needsUpdate. No per-frame allocation,
  recompilation or repeated material clones. Keep uniforms available to compiled colour/shadow
  programs through remounts. Warm shader variants before program-count measurement.
- Install equivalent discard on owned customDepthMaterial and customDistanceMaterial, creating
  owned depth/distance materials when the mesh has none, for spot/
  directional and point shadow passes. Do not overwrite custom shadow behavior without composing
  it. Refresh existing static lamp shadow maps and invalidate demand-render canvas after mask/pose
  changes, undo, delete, cancel or current-asset replacement.
- Apply identically to Model and both Proxy branches including all six face materials, error boundary
  and suspense fallbacks. Rebuild owned resources on material/GLTF/canvas remount, dispose owned
  cloned colour/depth/distance materials on unmount; never dispose shared textures/geometry.
  Derived preview masks disappear on cancel; no persisted-mask state. Ortho/perspective, read-only,
  walkthrough and undo show the same scene-derived opening geometry.

## 4. Raycast contract (C16)

Shader discard leaves CPU triangles intact. Filter host intersections whose world point satisfies
the exact shared discard predicate, allowing the recessed guest behind the hidden fragment to be
selected. Intact top/side still selects/drags host and carries guests. SurfacePicker uses top-plane
candidate queries, not shader ray hits or recessed baseY. Touch proxy picking uses the same world
point/descriptor predicate; no unfiltered transparent hit box swallowing the sink.

Tests include a grazing-angle camera ray through the y-band edge, rotated host, nested mesh transform,
proxy-box host with no loaded real triangles, and intact top/side controls. Keep the existing invisible
SelectionRing raycast fix; pointer filtering must not reintroduce the 08b selected-guest diamond bug.

## 5. Exact implementation files

Existing: apps/web/src/editor/three/PlacedItemMesh.tsx;
apps/web/src/editor/three/Viewport.tsx; apps/web/src/editor/three/SurfacePicker.tsx;
apps/web/src/editor/three/lampShadows.ts; apps/web/src/editor/three/surfaceGuestPicking.test.tsx;
apps/web/src/editor/SurfacePlacementUI.tsx (overflow/render limitation display only);
apps/web/src/i18n/locales/tr.json; apps/web/src/i18n/locales/en.json.
New proposed: apps/web/src/editor/three/recessMaterials.ts;
apps/web/src/editor/three/recessMaterials.test.ts;
apps/web/src/editor/three/recessPicking.test.tsx; apps/web/e2e/recessed-render.spec.ts.
09a2 owns pure descriptors/predicate/tests in packages/scene-engine/src/recessPlacement.ts and
recessPlacement.test.ts. 09b1 owns store/notice mapping and release integration; overlapping files
must be coordinated, not independently overwritten. No API/DB/native/asset-import file change.

## 6. Acceptance tests, evidence and out of scope (C15; D7)

Required unit/R3F coverage: **gate (S-01): no recess mask is reachable with the gate off (render tests, with a
scene whose items would otherwise be recessed); gate on: the tests below**; renderer draws exactly the
`recessCutoutsByHost` cutouts for shuffled item order and five children (four drawn, limitation shown); four masks, same cached GLTF in two hosts with different holes, material
arrays, nested transforms, band/edge truth table, colour tint/glow, inherited hooks and stable keys,
customDepth/Distance passes, no stale masks after cancel/delete/undo/remount, resource disposal.
Actual lit/unlit colour and all shadow-pass browser shader compilation and rendering are mandatory; string snapshots alone do not pass.
Visual regression fixtures (S-07): (a) rectangular inset basin, `recessShape=RECTANGLE`, passes; (b)
rounded-corner sink with `recessShape=null`, positive depth request is refused with `recess-shape` and the
host is rendered uncut. A rounded sink wrongly authored as RECTANGLE is a moderation risk (09a1 §4 admin
approval), not an engine or render test.

Playwright **asserts WebGL availability first**; unsupported WebGL/headless fallback cannot pass.
Use owned procedural bowl/rim/host meshes and measured maps. At least one deterministic test probes
known screen pixels for opening interior, intact rim, cabinet below band and shadow side; its
assertions must fail when the discard hook is disabled/removed (negative control). Capture above,
below and shadow-side screenshots too. Repeat two holes, rotated root, two independent instances,
colour variant, simple/six-material loading/error proxy, ortho remount, walkthrough and cancel/undo.
Pixel probes must exercise actual rendered colour/shadow differences, not merely inspect uniforms.
FLOOR_PLAN is SVG (`apps/web/src/editor/EditorPage.tsx:149`): only cleanup/history consistency
applies there; WebGL holes are tested in actual canvas modes and TOP_DOWN remount.
Desktop and mobile emulation remain separate from real native WebView evidence.

Hard performance/resource gates: after warm-up shader program count unchanged across repeated
add/drag/remove at fixed material/light configuration; material count returns to initial value after
unmount; no per-frame allocations from mask updates. Record renderer program/material counts,
frame-time baseline with/without four masks, scene/material counts and device/browser/camera path.
D7 is **record-only for frame time initially**; owner sets numeric budget after baseline. Native
WebView is **pending by default**, device remains owner's to name, not a gate invented for local
browser code acceptance and not a claim of native success.

Run web/engine impacted full tests, build/typecheck/lint and reviewed isolated API3101/web5274
acceptance with 09b1. Owned fixtures/cleanup must be reviewed, keyif_catalog_e2e/Redis6/keyif-catalog
only; preserve/restore bucket CORS if boot changes it. Do not operate existing API3100/web5273/M8/
SSH services. This docs task authorises no runtime/container/network/DB operation.

Out of scope: deck/tap chain, ellipse/CSG/front-slot masks, per-variant geometry, GLB edits, USDZ/AR/
Blender/export parity, paid assets, numeric performance budget before measured baseline. Browser
shader hooks do not automatically add cutouts to exported models or offline renders.

## 7. Acceptance note from the 09b1 review (R8)

09b1 keeps `mapMobileAssetUrls` unchanged for roots: a recess root's `asset.glbUrl` is still mapped to the mobile
derivative on touch, while `currentValidatedAsset.glbUrl` is never mapped. The cutout geometry is computed from the
strict-current primary asset, so **09b2 must render every recess root (a host with a positive-depth child) and every
positive-depth guest from `currentValidatedAsset.glbUrl`, on touch and desktop alike, never from `asset`/`assetVersions`.**
Acceptance test (touch tier): a root with recessed children renders the primary url, and an ordinary item on the same
device still renders its mobile derivative.

