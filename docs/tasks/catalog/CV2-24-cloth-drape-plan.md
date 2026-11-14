# CV2-24 B4e: cloth-simulated duvet / bedspread drape (prototype and plan)

Status: prototype, 2026-11-14. Branch `feat/cv2-24-b2-gen-bedding`. Not wired into `gen_bedding.py`; the B2 generator, its receipts, the folded models
and the tests are unchanged. Script: `tools/catalog-cv216/blender/cloth_drape/gen_cloth_drape.py`.

Why: the owner's verdict on the rev 13 swept skirt was "olmamış"; the target is a thin, limp white duvet with a smooth top, natural irregular folds over the
edges, soft vertical creases on the sides and pointed, uneven foot corners, the mattress side covered and the base partly visible below the hem (reference
screenshot, used only as a visual target, no asset copied).

Sizing (coordinator correction, owner decision D9 stands): the model is an **oversized idealised sheet per bed width**, not the real retail size. The real
size stays in the name only. The sheet is `Wp = Wm + 2 (drop + 0.02)`, `Lp = Lm + 0.008 + drop + 0.02` with `drop` = 0.30 (duvet) / 0.38 (bedspread);
the 0.02 is what the rolled mattress edge takes. The hem is NOT forced level: corners hang lower and pleat. Coverage is asserted on the settled mesh.

## 1. Approach (what the script does)

1. **Sheet**: a quad grid (`gridM` 0.025) of the idealised size, head edge at the mattress head end `z0`, 12 mm (duvet) / 8 mm (bedspread) above the
   mattress top, centred in x. The two FOOT corners are rounded (`cornerRadiusM` 0.08 duvet / 0.15 bedspread) to keep the corner tips off the floor of the
   lowest bed; rounding the head corners too was tried and rejected (it lifts the side hem next to the headboard, coverage fails). The plane's own metric UVs
   (`x / tileM`, `(z - z0) / tileM`) ride through the simulation and the post-process unchanged (continuous weave texture, no re-UV).
2. **Colliders: one conservative envelope per width** (same GLB on all four B1 styles of a width). In a space where the mattress top is `y = 0` (the rest
   plane, as the engine seats the guest) and the foot edge is the shared bed `zmax`: a flat-topped rounded box of the deepest mattress (0.235, edge radius
   0.025, the B1 edge radius; the quilted B1 mattress only removes material below this envelope, and its dimples would print through a thin cloth), plus every
   `gen_bedding.frame_boxes` box of all four styles shifted by `-topY` (the pure mirror of `gen_bed.build_bed` that the B2 Blender test already checks
   against the real builder; tubes become boxes = conservative), plus the highest floor (`-0.48`, the lowest bed). All four styles share `z0`, `z1`, `zmax`
   (asserted).
3. **Cloth physics** (factory startup, headless, frame stepping with `scene.frame_set`): mass vertex group pins the inner top (mattress footprint inset 0.10)
   and the head row over the mattress, so the top stays flat and close and the sheet cannot slide footward; seeded (`seed_of(leaf-member)`) low-frequency
   vertical waves on the overhang band (`perturbM` 0.025, wavelength ~0.30, ramp 0.20) plus a seeded lift of the free corners give the overhang a little
   excess rest length, which is what produces the irregular creases and the uneven corners. 150 frames, quality 10, collision quality 4, no self collision.
4. **Post-process** (deterministic Blender modifiers, evaluated once): planar dissolve 0.5 deg (only the exactly flat pinned top loses vertices; every
   simulated fold vertex is kept) + triangulate, then solidify 8 mm (duvet) / 4 mm (bedspread), offset +1 (grows outward from the simulated surface), rim on,
   even offset OFF (even offset exploded on decimated slivers: outer bboxes of 1.1-6.5 m in runs vE-vH).
5. **Normalise**: translate so min y = 0, centre x / z on the bbox; `down` = the mattress top above the origin (= the deepest point, a corner tip).
6. **Facts** (report.json): realDrop per side, hem heights, **coverage** (the highest hem vertex over the two sides incl. their head ends, the foot and the
   corners, against the bottom of the deepest mattress), clearance to every frame box of every style, vertices inside the mattress box, the engine placement
   error (product z-centre from the engine rule `zmax - (sl - foot)/2` vs the simulated one), `seat - down` per style.
7. **Export** through `gen_bedding.export_model` (holder material, baked fabric textures, `KHR_materials_sheen`, `patch_glb`): the same material contract as
   B2.
8. **Renders** on the real B1 bed (`gen_bed.build_bed`), placed by the engine rule, optional pillows (`gen_bedding.pillow_mesh`, plain factor materials,
   lying on the cloth, not simulated) and one dark cushion.

Geometry depends only on (leaf, width): **12 simulations cover the 72 draped assets**; the colourway only changes textures.

## 2. Parameters tried (all 160 duvet unless noted; Blender 5.2.2, M4 Pro)

| Run | Size | Key changes | Outcome |
|---|---|---|---|
| t1 | real 200x220 | first spike: bending 0.3, compression 8, perturb 0.01, grid 0.025, single surface | runs and settles (motion ~1 mm/frame); side hem at -0.18..-0.20, **mattress sponge visible (4-5 cm)**; sides stiff and flat |
| vA / vB / vD | real | perturb 0.03-0.04, bending 0.05-0.3, compression 1-5, vB self collision | side hem still -0.18: real 200 wide cannot cover the 0.235 mattress; vB self collision 1.3x slower, no visible gain |
| vC | "cover" 221x231 | real size scaled up to cover | covered (hem -0.284..-0.30) but square corner tips drop 0.436 |
| vE-vH | ideal | + collapse decimate 9 000 + solidify (even offset ON) | **solidify even-offset spikes** (bbox h 1.14 m, bedspread l 6.5 m): rejected |
| vI | ideal | even offset off | bbox sane; square corner tip drop 0.47: `seat - down` = 0.009 on dosemeli (< 0.02 floor rule) |
| vJ | ideal | all 4 corners rounded r 0.20 | head-end side hem lifted to -0.10: **coverage fails**; only foot corners rounded from here on |
| vK / vL | ideal | foot r 0.20 / 0.12, bending 0.02, compression 0.5 | covered; many small regular hem ripples (tablecloth look) |
| vM / vN / vO / vP | ideal | bending 0.05-0.3, compression 2-4, foot r 0.08-0.20, corner lift 0.06 | stiffer (0.15-0.3) gives the reference's soft few-fold character and a pleated pointed corner; vP not settled at 90 frames (3.7 mm/frame) |
| vQ / vR | ideal | frames 150; bending 0.3 / 0.15 | settled (0.7-1.1 mm/frame, collision-distance jitter); both acceptable |
| vT | ideal | grid 0.02 + planar + collapse to 9 400 | 6.7k triangles, hem detail lost (jagged); rejected |
| **vS = defaults** | ideal | grid 0.025, bending 0.15, compression 3, perturb 0.025 / 0.30, foot r 0.08, frames 150, planar 0.5 deg, solidify 8 mm | **chosen**: 12 288 triangles, 1.03 MB, coverage margin 6.9 cm |
| bedspread defaults | ideal 240x241 | mass 0.08, bending 0.05, compression 2, foot r 0.15, solidify 4 mm | covered (margin 15 cm); corner tips reach the lowest floor (see 5) and the hem looks ragged at the floor |

## 3. Results of the defaults

| Asset (leaf, width) | sheet (m) | triangles | GLB bytes | coverage margin below mattress bottom | realDrop L / R / foot | `down` | outer w x l x h | seat - down (baza / ahsap / metal / dosemeli) | min frame clearance | verts in mattress box |
|---|---|---|---|---|---|---|---|---|---|---|
| duvet 90 | 1.54 x 2.228 | 10 276 | 982 656 | 0.0675 | 0.368 / 0.420 / 0.421 | 0.4216 | 1.100 x 2.009 x 0.442 | 0.098 / 0.078 / 0.068 / 0.058 | 0.008 | 0 |
| duvet 160 | 2.24 x 2.328 | 12 288 | 1 026 924 | 0.0686 | 0.417 / 0.418 / 0.399 | 0.4179 | 1.778 x 2.120 x 0.438 | 0.102 / 0.082 / 0.072 / 0.062 | 0.008 | 0 |
| duvet 180 | 2.44 x 2.328 | 10 996 | 998 496 | 0.0682 | 0.419 / 0.349 / 0.421 | 0.4212 | 1.956 x 2.125 x 0.441 | 0.099 / 0.079 / 0.069 / 0.059 | 0.0079 | 0 |
| bedspread 90 | 1.70 x 2.308 | 16 044 | 788 448 | 0.1538 | 0.474 / 0.474 / 0.475 | 0.4759 | 1.076 x 2.075 x 0.488 | 0.044 / 0.024 / **0.014 / 0.004** | 0.0059 | 4 |
| bedspread 160 | 2.40 x 2.408 | 18 588 | 844 420 | 0.1540 | 0.474 / 0.474 / 0.442 | 0.4780 | 1.900 x 2.130 x 0.491 | 0.042 / 0.022 / **0.012 / 0.002** | 0.0060 | 9 |
| duvet 180, REAL size 220x240 (comparison) | 2.20 x 2.40 | 8 748 | 949 040 | **-0.056 (sponge visible)** | 0.419 / 0.417 / 0.406 | 0.4192 | 1.939 x 2.114 x 0.439 | - | 0.008 | 0 |

- `realDrop` is the deepest point per side; the corners are deeper than the straight hem (the straight side hem sits at -0.30 / -0.39). The duvet's
  idealised 0.30 drop is met along the sides and the foot; the corners fall to ~0.42, the "drooping corners" of the reference.
- Engine placement error (support at `z0`, product z-centre by the engine rule vs the sim): x -0.9..+7.2 mm, z -1.6..-5.9 mm; the cloth's head corners swing
  3-12 mm past `z0` (beside the headboard), which is where the z error comes from.
- Bedspread "verts in mattress box" (4 / 9) count vertices inside the mattress's *bounding box*; the collider has a 0.025 rolled edge, so these are most
  likely in the empty rolled-edge corner of the box, not inside the mattress. To be confirmed with an exact rounded-box test before production.
- Coverage is met with >= 6.7 cm everywhere for duvets and >= 15 cm for bedspreads; the real-size 180 duvet run shows why the real size cannot be the model
  (hem 5.6 cm above the mattress bottom, the sponge strip shows).

## 4. Determinism evidence

All on Blender 5.2.2 (arm64, M4 Pro), duvet 160, defaults, `PYTHONHASHSEED` unset (no hash-order dependence in the script):

| Run | threads | sim vertex sha256 (raw settled sheet) | post-processed vertex sha256 | GLB sha256 |
|---|---|---|---|---|
| process 1, run 1 (`-t 1`) | 1 | f6bad0326325c194... | 1f778f895706b878... | 24853ded9169a403... |
| process 1, run 2 (scene rebuilt with factory settings, fresh cache) | 1 | f6bad0326325c194... | 1f778f895706b878... | 24853ded9169a403... |
| process 2 (default threads) | 12 | f6bad0326325c194... | 1f778f895706b878... | 24853ded9169a403... |
| tuning run vS (4 Blender processes in parallel) | 12 | - | - | 24853ded9169a403... |

So on one Blender build and one architecture the whole chain (sim, planar dissolve, triangulate, solidify, export, patch) is byte-identical across runs,
processes and thread counts. Full hashes are in the work report files (`/private/tmp/claude-501/b4e-work/det1/report.json`, `det2/report.json`).

What this does NOT show, and the contract proposal:
- **5.2.2 vs 4.2.3 will differ** (different solver builds), and **arm64 vs the server's x86_64 will differ** (floating point); byte identity holds only within
  one image on one architecture.
- Proposal: **simulate once on the pinned `renoda/blender:4.2.3` image, bake the 12 settled post-processed meshes to a frozen source** (e.g.
  `cloth-drape-v1/<leaf>-<width>.json` or `.npz` of vertices / faces / UVs, each pinned by sha256 in a manifest), and make the asset generation a pure,
  deterministic step from that baked mesh (normalise, export, textures, receipts). Re-running the sim on the same image must reproduce the baked sha
  (checked in CI on the image, not on the Mac runner). The 72 assets then never depend on the solver at generation time.

## 5. Contracts: kept, changed, renegotiated

| Contract | Status |
|---|---|
| GLB static mesh, one fabric primitive, `KHR_materials_sheen`, baked textures, doubleSided | **kept** (same exporter path) |
| origin bottom-centre, min y = 0, bbox centred x / z | **kept** (normalise); the support centre is off the bbox centre by <= 7 mm (x) / 6 mm (z): needs a tolerance (proposal 1 cm) or `support offset` metadata |
| support footprint (W + 0.025) x (L + 0.008) | **kept as the engine number** (the cloth physically lies on the mattress footprint; the engine footprint rule is unaffected) |
| rest plane = `down` above the origin | **kept in meaning, value changes**: `down` = mattress top above the origin = the deepest corner tip, 0.418-0.422 (duvet) / 0.476-0.478 (bedspread), no longer the pinned 0.30 / 0.38; per asset, from the baked mesh |
| outer h = thickness + down, thickness 0.055 / 0.010 | **renegotiate**: the cloth top is 0.012 + 0.008 = 0.020 (duvet) / 0.008 + 0.004 = 0.012 (bedspread) above the rest plane; the "thin limp" look of the reference is a thin sheet. The 4c consistency rule `|height - down - thickness| <= 0.005` holds with these thickness values |
| level hem (hemSide / hemFoot level, sides = foot) | **dropped** (owner reference: uneven corners); replaced by the **coverage assertion**: every hem vertex except the head row below the deepest mattress bottom by >= 0.05 (measured >= 0.0675) |
| outer w = support w + 2 side, outer l = support l + foot (pinned reach 0.075 / 0.055) | **changes**: side / foot are measured per width (duvet side 0.065-0.088, foot 0.094-0.112; bedspread side 0.076-0.138, foot 0.111-0.155) |
| <= 20 000 triangles | **kept**: duvet 10.3-12.3k, bedspread 16.0-18.6k; **risk**: the 180 bedspread (2.60 x 2.41 sheet) is estimated at ~21k with grid 0.025: needs grid 0.028 or a collapse step on the top band |
| <= 4 MB | **kept** (0.79-1.03 MB) |
| frame clearance >= 5 mm against all four styles | **kept by construction** (collider union): 7.9-8.0 mm duvet, 5.9-6.0 mm bedspread (the cloth collision distance) |
| floor: `seat - down >= 0.02` else the folded fallback | duvets pass on all four styles (>= 0.058); **bedspreads fail on metal-karyola (0.012-0.014) and dosemeli-cerceve (0.002-0.004)**: their corners reach the floor of the lowest bed in the sim. Options: bedspread drop 0.34, a larger foot-corner radius, or accept the folded fallback on the two lowest styles (owner decision) |
| determinism (byte-identical on the pinned image) | holds within one build / arch (section 4); production via the baked-mesh contract |
| folded models | **unchanged** (not touched by this work) |
| listing size = outer bbox | now **varies per leaf and width, not per bed style** (one GLB per width) and not per colourway |
| `drape-v1.json` | becomes **generated from the baked meshes** (measured side / foot / down per width), version 4; drift check against the baked manifest instead of the size table |
| 4c migration CHECKs | `0 <= side, foot <= 0.15` must widen (bedspread 90 foot 0.155): proposal `<= 0.20`; `0 < down <= 0.6` OK; `down < bounds_height` OK |
| engine support footprint, `supportFootprintOf` | unaffected |
| fixtures (fit-matrix-24b2.json, explicit-size-matrix-24b2.json) and the 66-D parity rows | **regenerate** (outer w / l / h and drape values change); explicit sizes (names, real sizes) unchanged |
| watertight | solidify with rim gives a closed shell by construction; not yet asserted (add `is_watertight` on the baked mesh) |

## 6. Collider: per-style vs a generic envelope per width

The same duvet GLB is used on all four bed styles of a width, so per-style simulation would give four GLBs per asset (4x the assets, a style-dependent pick,
schema change) or would have to choose one style and risk penetrating the others. **Proposal: the envelope per width** (used in this prototype): the union
of the deepest mattress and the frame boxes of all four styles, aligned at the mattress top and the foot edge exactly as the engine places the guest. By
construction the cloth clears every style (measured >= 5.9 mm); on the styles whose frame is narrower or lower the cloth hangs a few mm off it (invisible).
Cost: on the divan the cloth hangs 5 mm off the base, on the open metal frame the cloth does not swing in under the rail (it behaves as if the base were
solid), which also looks right for a made bed.

## 7. Run time on this machine (M4 Pro, 12 cores)

- Simulation of one (leaf, width): duvet 160 **21.6 s** (default threads) / **46.8 s** (`-t 1`), alone; 25-70 s when four Blender processes run in
  parallel. Post-process + export: ~1.5 s. Texture synthesis per colourway as in B2.
- Production: 12 simulations ~5-15 min, plus the per-asset export / texture / render work of B2 (the renders dominate: 30-85 s each at 48 samples in
  parallel here). The server's x86 image may be slower or faster; budget 2x.

## 8. Reference comparison (honest)

Render in the reference's terms: `/private/tmp/claude-501/b4e-renders/reference-match.png` (160 duvet, baza-kapitone antrasit, two pillows, one dark
cushion, 3/4 foot-corner view, soft indoor light).

What matches: dark box base partly visible below the hem; white thin cloth; smooth top lying close to the mattress; the mattress side is fully hidden; the
side hem is roughly even; the foot corners fall lower than the hem, pleat and are uneven left vs right; no machined level edge.

What does not (yet): the reference cloth leaves the mattress edge with a soft rounded shoulder and flares slightly outward (a filled duvet), ours drops nearly
straight down close to the base, so it still reads more like a bedspread / sheet than a duvet; the reference has a turn-down under the pillows, ours a flat
head end; our hem has small high-frequency waves (perturbation + grid) and the bedspread hem looks ragged where it meets the floor; the reference corners
point outward more strongly; pillows and the cushion are placeholders (the reference's flanged pillowcases are a later pillow task, not done here).
Next tuning candidates: an internal-pressure or thicker two-layer duvet (Blender cloth `use_pressure` on a closed thin pillow) for the shoulder and flare,
a lower-amplitude perturbation for the bedspread hem, a turn-down band at the head.

## 9. Product structure (owner question on a combined "nevresim takımı")

The simulation does not depend on it: the drape geometry is per (leaf, width). A combined set (duvet cover + 2 pillowcases) would only add pillowcase GLBs
and a set product grouping them; the duvet mesh, its baked source and the contracts above stay the same.

## 10. Risks

1. Solver drift between 5.2.2 / 4.2.3 and arm64 / x86: handled by the bake-once contract (section 4).
2. Shape regressions are invisible to hashes: add metric gates on the baked mesh (coverage margin, clearance, floor, triangles) and keep the review renders.
3. Bedspread floor contact on the two lowest styles (section 5).
4. 180 bedspread triangle budget (section 5).
5. The head-corner swing past `z0` (<= 12 mm) vs the engine's support-head assumption.
6. The look still differs from the reference in fullness (section 8); more tuning or a pressure duvet may be needed before the owner accepts it.

## 11. Estimate to productionise

| Work | Size |
|---|---|
| Bake step: run the 12 sims on 4.2.3, write the baked mesh files + sha manifest, re-run check | S-M |
| Generator integration: `gen_bedding.py` reads the baked mesh for duvet / bedspread instead of `cover_mesh` + `skirt_mesh`; receipts (measured side / foot / down, coverage margin, clearance, baked sha) | M |
| `drape-v1.json` version 4 from the baked manifest, drift check, params validation changes (drop the pinned reach / level hem), migration CHECK widening (foot <= 0.20) | S-M |
| Tests: pure tests on the baked meshes (coverage, clearance on 48 beds, floor, triangles, watertight, UV continuity), fixtures regenerated, Blender test of the export | M |
| Bedspread floor / 180 budget decisions applied, look tuning round with the owner | S-M |
| 72 draped GLBs + receipts + renders on the server (folded models unchanged, regenerated only because receipts change) | S (machine time ~1-2 h) |

Total about 3-5 working days including one owner look round.

## 12. Owner decisions needed

1. Is the reference-match render's character acceptable as the direction (thin sheet, uneven drooping corners), or should we push for the fuller duvet
   shoulder / flare (pressure duvet, more work)?
2. Bedspreads touch the floor at the corners on the two lowest bed styles: shorten the bedspread drop (e.g. 0.34), round the corners more, or accept the
   folded fallback there?
3. Accept the contract changes of section 5 (measured `down` ~0.42 / ~0.48 instead of 0.30 / 0.38, thickness 0.020 / 0.012, no level hem, coverage
   assertion, CHECK foot <= 0.20, bake-once on 4.2.3)?
4. The duvet pinned top is perfectly flat (no turn-down at the head): add a turn-down band later?
