# S7-07a — validation notes

Commits: `1ec99461` (implementation), then the review-fix commit that adds this file.

## Independent review (2026-12-14): approve with changes, no blockers

Verified by the reviewer:
- R3F 9.7.0 `configure` compares the `gl` prop shallowly, and the store-built prop equals the renderer, so Neutral is never
  re-applied.
- The frame-loop hold, its release and the stale token behave as specified.
- k is unchanged (`forEachKeyTexel` is line-for-line the old loops).
- The encoder is byte-identical with gains [1,1,1].
- White balance runs in the specified order.
- `displayLogLuminance` uses the same texels, weights and occlusion test as k.
- The fixture glow is never double-scaled, and Render and the bake see the unscaled base.
- With no bake, or a v1 bake, the behaviour is unchanged apart from the overlay flags.

Fixed after the review:
1. `BakedCamera` reads "perspective" from its own canvas's camera, not from the global camera mode. The store remembers its
   owner, so the outgoing canvas of a TOP_DOWN ⇄ perspective swap neither switches itself on nor resets the other canvas's
   state.
2. `RenderBridge.resume` keeps the loop stopped while a baked-camera compile hold is active.
3. `isEmissiveGlowMesh` classifies a fixture by its unscaled glow (`fixtureGlowBase`), so the gain cannot move a mesh between
   "receiver" and "glow".

Each fix has a regression test. The finding-3 test fails without the fix (checked by reverting it).

Accepted as nits:
- `lightmapApplied` is one global flag shared by both canvases. A pre-existing race, now visible only as staying on Neutral.
- After ORBIT → TOP_DOWN, the plan canvas can draw one ACES frame; it is hidden by the fade.

## Overlays checked (§4, §9 item 8)

`toneMapped = false` set:
- `SelectionRing`, `FloorTargetMarker`, the vertical height handle;
- `ItemOutline` / `ShellEdgesLine` (also the opening and structure outlines);
- Wall, ceiling and floor outlines, the door arc;
- `DraggableOpening`'s draft outline;
- `PlacementHintLine`, `DimensionLine` (spacing included);
- `CeilingHolePreview`, `SunHandle`;
- `AreaEditHandles3D` (dots and drag preview, reused by the zone handles);
- the captured-object selection `Edges`.

Already untone-mapped: `FixtureDisc`, `FixtureHalos`, `WindowNightSky`, `ledLook`, `SkylightSkyCard`.

Left alone on purpose:
- `KitchenGhost` (a lit preview), `WallRail` (product geometry), invisible pick and touch meshes;
- HTML labels;
- the shell selection highlight (part of the lit material);
- the shell's leaving ghosts.

Side effect in edit modes: white and bright overlays read about 10–15/255 brighter, because Neutral no longer compresses
them. Mid-tones are nearly unchanged. The presentation-mode pixel check (±30) still holds.

## Not verified here (needs a real device or a deployed environment)

- §7 manual acceptance: a baked view against a Render of the same view (walls within ±20 sRGB).
- §9 item 10: whether iOS WebKit, and the app's WebView, expose `KHR_parallel_shader_compile`, and the hitch when entering on
  a phone (≤ 300 ms). No "hazırlanıyor" state is implemented; add one if the phone measurement fails.
- The e2e scenario in `light-walkthrough.spec.ts` (needs the API and DB).
