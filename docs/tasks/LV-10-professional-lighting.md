# LV-10 · Interior lighting in 3D, Walkthrough and bake

Status: implemented locally and under verification. Initial controlled reproduction on ad45ca7, rebased onto 7607da5d (#249). Owner request 2026-12-16.

## Goal and evidence

The owner wants to judge an actual five-shade chandelier, tune colour temperature in 3D and Walkthrough and see realistic shadows and material reflections. A single screen-space glow at the fixture pivot, white bulbs that ignore their setting and a dark ceiling are the primary failures. This request changes the S1-03 / S7-07d choice to withhold fixture feedback before a successful bake in the illuminated perspective view. Keep the low-cost placement view available. No changes to the owner's saved room or production environment.

Reproductions on the unmodified branch, using a separate reference scene and local Apple Metal WebGPU:
- An uncut ceiling reuses the +Y floor. The same isolated ceiling sample with +Y gives 0 lx vs 95.91 lx at −Y.
- Five analytic points and a single additive halo coexist. A bulb-named parent can discard five children. Even a metal arm can become a transmissive shade after bake matte conversion.
- The default active UI profile and the IES lookup differ on all nine fixture test kit types. A 60 cm panel loses shadow softness with a profile. The seeded floor uplight sends its energy away from the ceiling under the default upward aim.
- White emissive surfaces ignore Kelvin. Adaptive white balance removes much of the remaining colour. Changing colour invalidates the bake while the unbaked display rig has no fixture lights.
- The sum of nine fixture passes agrees with a cold combined pass within 0.2% on an open receiver. Growing the number of independent IES maps on an already initialized tracer is unreliable. Do not rely on that update path.

## Architecture review

Independent pre-implementation review completed 2026-12-16. The implementation must gate live lights on actual lightmap detachment, classify original material slots before matte conversion, keep Render and bake inputs coherent across asynchronous work, release IES maps on every exit, and invalidate prior lightmaps without breaking their manifest format.

## Implementation slices

1. Shared fixture resolution in packages/scene-engine and apps/web/src/editor. Reconcile colour, lumens, profiles, legacy optics and estimates. Read effective opening facts once per bake or render. Fix the ceiling direction without altering the floor or cut ceilings. Keep cache compatibility explicit and invalidate affected bakes.
2. Use one definition of emitter placement and material roles in the live and traced scenes. Prefer measured model centres. Preserve housing shadows, authored details and diffuse/metal/glass distinctions. Use a documented approximate placement on ambiguous assets. Remove central chandelier billboards. A multiple-bulb fitting still has one lumen budget.
3. Light feedback in both perspective views while editing, independent of an existing bake. Keep an accessible placement view and avoid duplicate direct light with a bound bake. Respect device budgets, guard stale edits, avoid per-frame geometry churn and leaked textures. Previewing day/night must not silently create saved revisions. Report approximate previews. Lighting controls belong to the lighting panel, with Turkish and English translations.
4. IES and area fixtures. Fail safely for corrupt input. Respect luminous extent and orientation, normalize flux for analytic falloff, and give Render and bake the same complete input. Keep the WebGPU tracer lazy and create fresh resources when an IES set grows. No new GPU service or dependency.
5. Improve material response and preserve texture detail. Separate visible PBR/probe materials from the temporary matte irradiance receivers. Keep metal and geometry out of lamp emission. Keep colour visible at fixed balance, preserve HDR detail and avoid a second illumination pass. Improve practical tools for isolated source checks, scenario comparisons and working-plane estimates, clearly distinguishing estimates from measured photometry.
6. Validate with regression, CPU photometry, browser and GPU tests. Record what is verified and remaining production/asset-specific limits. Candidate improvements at higher cost (multiple reflection volumes, full room relighting groups, real-time ray tracing and new asset authoring UI) require measured benefit and must not compromise phone fallback or old scenes.

## Acceptance

- A five-cup fixture has five correctly located contributors, emitting surfaces track tint and dimmer, a dark support stays opaque, the pivot is not a light. Zero, half and full power, nested names, unnamed models and off state covered.
- In a closed test scene the underside responds to a light below. Direct sun cannot illuminate that underside through a closed roof. Both orientations, holes and sharing with the floor are tested.
- 2700, 3000, 4000 and 6500 K change a neutral reference patch monotonically at equal nominal flux. Toggling 3D/Walkthrough does not change the source set. Never double-count a matching bake. Non-lighting UI, older manifests and model caches stay usable.
- Physical profile and energy agree across panel, live approximation, bake and Render. Cover all nine classes, generated profiles, custom errors, area shadows and floor uplight direction. Check the mixed contribution against separate sums at fixed exposure. Account for missing assets and built-in LEDs.
- Preserve material data and plausible contact/shadow contrast, verify WebGL fallback and actual WebGPU where available. Screenshots or measurements accompany the validation. Do not claim measured lux or hardware performance without evidence.

## Boundaries

Keep code, tests and this spec in English, translate UI strings through the two locale files. Stay on the isolated feature branch. No public API break, production write, paid render, new dependency, external communication, push, PR, merge or deploy. Never repurpose an existing database. The specific production chandelier has been tested locally with the public desktop and mobile GLBs. The binaries and the owner's saved design are excluded from source control.

## Implementation decisions under test (2026-12-17)

- An ephemeral automatic view follows the last actually bound lightmap. Live and single-fixture views detach it. Placement is the previous neutral rig. The saved document does not carry these switches. The day/night control in Walkthrough also works on an editable room. The v5 signature includes effective catalogue optics, door and glazing inputs, without short-lived access parameters.
- A chandelier uses model anchors, then surface centres, then a five-point ellipse. Both inferences are disclosed. White islands on a shared textured primitive require a dark housing, a plausible radial layout and non-metallic material. Derived geometry belongs to the instance. Generated fallback locations do not force an ambiguous fitting to glow as a whole.
- Preview is approximate and WebGL-compatible. Its desktop/touch budgets are 8/5 point and 4/2 spot slots, with 3/1 cached point shadow maps plus a spot. Spread slots across fixtures. Bake and Render trace all sources without these limits. A maximum 12% of each fitting's flux can be visible area emission, subtracted from analytic or IES emission.
- Use a fixed neutral white balance. Sample the underside of the ceiling. Isolate receiver materials during lightmap binding, pad atlas charts for denoising and use original material response for room capture. Night with glazing includes an exterior contribution even with all lamps off.
- Validate photometry and fall back to analytic profiles with a diagnostic. Use a native Lambertian rectangle for the matching panel profile. Use the fixture flux to scale the normalized distribution. The workplane is a direct artificial-light estimate, excluding visibility, interreflection, daylight and built-in strips. It is not a compliance calculation.
- Resolve the original GLB before inspecting material properties. For a single material containing a dark support and aligned pairs of glass shells, use verified shell groups to assign mapped light cores. Keep the world-space centroid of each core in the local coordinates of the new geometry. Preserve depth at the front skin and gate unsplit emissive textures on opaque hardware. Suppress a point approximation's own exaggerated arm silhouette only for the corresponding live shadow pass.
- The v2 lightmap manifest already records headroom. Use 64 with a 24-unit shoulder in new maps, retain the recorded setting on read, and keep exposure independent of per-channel clipping.
- Deferred for owner evaluation: explicit emitter authoring, multiple local reflection captures and a fully occluded workplane solver. Geometry-based locations are approximate. The manufacturer has not supplied photometry for the test product.

## Real asset regression

- Public product 535ec939-b90b-53ce-b9ba-733f42508b21, asset version 1. Both variants have a single primitive with two skins per white cup and a shared emissive mask. The desktop and mobile variants have 50,000 and 25,000 triangles respectively.
- On an unscaled model the five recovered centre heights are 0.15169 m. The previous ring misses by 30–62 mm. The two files agree within 0.015 mm in model coordinates. Neither comparison measures a physical fixture.
- In the Playwright display suite, `DISPLAY_LIGHTING_CUPS` may point to a local directory with those versions as `actual.glb` and `actual-mobile.glb`. Run the test matching `LV-10 inspection` with one worker. It verifies geometry counts, world positions, the off-centre layout, support, diffuser colour and unchanged light intensities. The default suite uses the repository's seed. It never downloads external models.
- Separate local WebGPU test with the reference bedroom, 1024 atlas and 40 requested samples per texel. Compare chandelier-only at 2700/6500 K, chandelier plus a desk lamp at 3500 K, and lights off with a window. Inspect the day and night textures, actual v2 binding and probe, count the markers and check for GPU faults. Capability and upload are replaced by local test doubles. The saved customer scene and production uploads are outside this test.
- For 1,148 desk samples between 0.13 and 0.28 m from the task lamp, the calculated mean increased from about 43 to 310 lx. Replay of the same HDR values through the old and new 8-bit transfer functions retained approximately 23% and 95% of the mean signal at this location. Values describe the fixture assumptions and this scene only.
- The independent follow-up review confirmed the original blocking issues were fixed. The final finding about unsplit metal and non-metal emissive masks is covered by both mounted and offline tests.

## Follow-up acceptance · smooth surface seams

The control bake shows abrupt differences where the UV atlas cuts a continuous surface, especially on a rounded cushion and a small brass vase with its environment reflection disabled. Changing roughness alone cannot address the diffuse seams. Compare equal-position samples across chart cuts before and after encoding, and inspect the real bound result. Limit changes to the item bake, after denoising, before compression. Do not change binding UVs, hard edges, separate meshes, shell exposure, the live renderer or persisted schemas. Keep work bounded, test constant input, smooth versus hard edges, black and HDR, and repeat the camera test. Prefer local seam correction over a global blur.

Implementation and review: the item bake identifies two-sided smooth edges across automatically packed charts. Five bounded sweeps match bilinear samples in linear display space after the highlight shoulder. Prefer the gutter over measured texels. Exclude authored UVs, box fallback, crowded charts that may overlap, hard normals, point contacts and non-manifold edges. Cap at 8,192 triangles per mesh, 40,000 total and 16,384 sample pairs. No new UV version or file format. In the 72-sample control scene, p95 absolute discontinuity at held-out night samples fell from 5.45 to 0.36 for the vase and from 1.50 to 0.08 for the cushion (decoded display irradiance, 1,105 pairs each). The shader still preserves the room reflection. Small patches can remain at this resolution. No blocker identified in the separate seam review.
