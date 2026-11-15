# CV2-24 B4e: cloth-simulated duvet / bedspread drape (prototype and plan)

## Rev 16b on 4.2.3 (server validation, 2026-11-15)

The orchestrator ran the committed script with the rev 16b defaults (`gen_cloth_drape.py` sha 306be747…) for duvet 160 on the pinned
`renoda/blender:4.2.3` image (Blender 4.2.3 LTS, x86_64, ai-server).

**Server result:**
- `gatesOk` true; 11 926 triangles (Mac 5.2.2: 11 946).
- In-process repeats with `-t 1` and a separate default-thread process gave identical GLBs.
- GLB sha256 prefixes: duvet `0b440e8d3a7a`, fitted sheets h225 `6f408d579e12`, h230 `c46f10c7c0fe`, h235 `583f8bd5abec`.
- The pulled-back files are in `/private/tmp/claude-501/cloth423/`.

The comparison below is against a fresh Mac 5.2.2 run of the same commit (duvet GLB `898b5219…`, the accepted rev 16b).

**Geometry drift, duvet.**

| Measure | Value |
|---|---|
| Vertex counts (4.2.3 / 5.2.2) | 5 967 / 5 977 (different triangulation after the decimate, so compared by surface distance, not by vertex index) |
| Mean point-to-surface distance (4.2.3 → 5.2.2 / reverse) | 0.59 mm / 0.61 mm |
| p95 | 1.9 mm |
| p99 | 4.0-4.9 mm |
| Max | 15.5 mm / 14.2 mm |
| Points over 1 cm | 10 / 7 of ~5 970 |
| Points over 5 mm | 43 / 56 |

The largest deviations sit in one foot-corner fold: GLB coordinates (0.85, 0.12, 0.76), the right foot corner's edge roll.

**Geometry drift, fitted sheet h230:** identical geometry (0.0 mm by vertex index). The sheet is pure Python, so only the GLB encoding differs between the two
Blender exporters.

**Gate and contract values (4.2.3 vs 5.2.2):**

| Value | 4.2.3 | 5.2.2 |
|---|---|---|
| `down` | 0.0966 | 0.0963 |
| side / foot overhang | 0.2020 / 0.1666 | 0.2027 / 0.1665 |
| outer w x l x h | 2.0290 x 1.6275 x 0.2261 | 2.0304 x 1.6279 x 0.2257 |
| off-centre x / z | +2.0 / -1.4 mm | +2.3 / -1.7 mm |
| hem outside frame min (foot / L / R) | 0.0977 (0.1148 / 0.1028 / 0.0977) | 0.0940 (0.1151 / 0.1027 / 0.0940) |
| frame clearance raw (min style) / final | 0.110 / 0.0755 | 0.1064 / 0.0721 |
| penetration (mattress + sheet) | 0 | 0 |
| seat - down min | 0.383 | 0.384 |
| final-mesh self-intersections | 749 | 842 |
| simulation time | 33 s (x86 server) | 26 s (M4) |

**Renders.** The 4.2.3 duvet is rendered with the same cameras, beds, lights, textures and the h230 / h235 sheet geometry (identical to the server's), next
to the 5.2.2 rev 16b renders. Files in `/private/tmp/claude-501/b4e-renders/`:
- `rev16-423-low-side.png`, `rev16-423-three-quarter.png`, `rev16-423-top.png`;
- each image, left to right: Kreativ reference, ahsap 5.2.2, ahsap 4.2.3, baza 5.2.2, baza 4.2.3.

Per-pixel difference between the 5.2.2 and 4.2.3 renders of the same view:
- mean 0.004-0.005 (0-1 scale);
- 0.04-0.08 % of pixels differ by more than 0.05;
- at most 0.01 % by more than 0.15.

These are Cycles noise and the one corner-fold edge.

**Verdict:** the accepted look is preserved on 4.2.3. Slab, short drop, frame visibility, turn-down, foot-corner tips and fitted sheet are visually
indistinguishable from the 5.2.2 renders. All contract numbers move by under 1 mm except the hem-outside-frame minimum (+3.7 mm, at the right side) and
one corner fold (up to 1.5 cm locally). The frozen reference is therefore the 4.2.3 output (bake-once rule, section 4), and the Mac 5.2.2 hashes are not
production values.

## Rev 16 reference analysis (the owner's three IKEA Kreativ screenshots, 2026-11-14)

The owner sent three more Kreativ screenshots (`/private/tmp/claude-501/kreativ-ref/k1-low-side.png` 3022 x 1716, `k2-three-quarter.png` 1222 x 656,
`k3-top.png` 764 x 854; visual targets only, nothing copied). Owner on k1: "bu kadar iniyor" (it only drops this much). They change the target from a
skirt to a SLAB. Measurements below; pixel positions refer to each image as given. Metric values are estimates scaled from the MALM frame: Queen outer
width about 1.77 m, so ~3.7 mm/px in k3; the side panel is ~20-25 cm tall.

- **The duvet is a thick puffy slab lying on the mattress top, not a skirt.**
  - k1: the edge facing the camera reads as a fat rounded roll. Near the foot end it is ~40 px tall in the 2564 px wide display, against ~60 px for the
    frame side panel, i.e. a roll ~6-10 cm thick.
  - k2: the near long edge is a soft rounded rim of ~25-35 px.
  - The top is smooth with a gentle loft; no wrinkles.
- **Short drop.**
  - k1 and k2: on the long sides the duvet edge sticks out past the frame's side panel and droops only a few cm. In k1 the edge near the foot overhangs the
    frame face by ~50 px against a ~60 px panel, ~12-15 cm. Its lowest point lies about at the frame top.
  - The frame side panel stays fully visible below it (k1: the whole dark panel from the foot to the headboard; k2: the black band under the near long
    edge). The duvet does not try to cover the side of the bed.
- **Foot.**
  - k2: the duvet overhangs the foot by roughly 10 cm.
  - The near foot corner droops further into a soft pointed tip, to about the frame's mid-height (k2 ~(850, 585) against the frame top ~(775, 520)).
  - The far foot corner sticks out almost horizontally as a wing (k2 ~(1100, 330)).
  - The foot hem is slightly wavy, with no tight folds.
- **Top view (k3).**
  - The outline is a near-rectangle with slightly wavy edges: x 148 → 650 (~502 px ≈ 1.86 m) against the frame's ~478 px (≈ 1.77 m). So ~4-20 px
    (≈ 2-7 cm) wider than the frame on each side, and ~17 cm per side wider than a 1.52 m Queen mattress.
  - The duvet starts ~135 px (≈ 0.5 m) after the frame's head end. The pillows lie on the mattress, not on the duvet; the white fitted sheet shows between
    and around the pillows and at the head-side mattress edge.
  - A turn-down band runs across the full width at the duvet's head end: ~90 px in plan (y 285 → 375), ≈ 25-33 cm including its rounded fold.
- **Consequence.** Covering the mattress side is NOT the duvet's job: on the screenshots it is the fitted sheet's (white, tight on the mattress). The owner
  said earlier that the sheet must sit tight on the sponge. The "coverage of the mattress side >= 5 cm" gate is therefore dropped for the duvet. A FITTED
  SHEET (çarşaf) asset covers the mattress top and sides down to the mattress bottom.

## Rev 16b slab duvet + fitted sheet: method, results, honest comparison

Status: the duvet default in `gen_cloth_drape.py` (`tentShape: "plateau"`). It replaces rev 15 and the rev 16 belly variant. That variant was built and
then stopped when the screenshots arrived; its renders are kept as `mA-*` / `mC-*`. The bedspread is unchanged.

**Duvet method:**
- **Collider: a wide flat plateau, never the bed.** The plateau sits at the duvet's loft height (mattress top + 0.075). It reaches 0.12 m past the widest
  frame face on the long sides and 0.10 m past the foot face, with an edge radius of 0.04 m and a short vertical face below.
- **Sheet size:** only 0.07 m larger than the plateau per edge. The edge therefore rolls over and droops a few cm; nothing reaches down the bed side.
- **Head end:** the sheet starts 0.55 m after the mattress head end (`headOffsetM`), so the pillows lie on the fitted sheet, as in k3.
- **Cloth:** grid 0.03, bending 2. The inner top is pinned. The perturbation is small (wave 8 mm) with a corner lift of 2 cm.
- **Foot corners:** rounded r 0.10, but by mapping the corner square onto the quarter disc (`cornerMap`) instead of dropping grid nodes. This gives a smooth
  outline and no stair-step crumples.
- **Post-process:**
  - a crown of 2.5 cm (gentle loft on the top);
  - planar dissolve, then collapse decimate on the flat top only (target 7 000);
  - a **6 cm shell** grown inward, using Solidify in "complex" mode with a ROUND boundary: a fat rounded edge;
  - the shell drops to 60 % thickness in the corner folds.
- **Why the Bevel modifier was dropped:** it was tried for the rounded rim. It left run-to-run noise in a few UVs: 5 bytes of TEXCOORD_0 differed between
  runs in one process, found by diffing the GLB buffer views. So it was replaced.
- **Turn-down band:** a separate soft slab (`gen_bedding.slab_mesh`), 0.28 × 0.035 m with rounded edges, on the duvet top at the head edge. It is part of
  the same GLB and material.
- **Texture:** a smooth cotton look (prototype override: the look's field becomes the `satin` field, relief × 0.3). No weave or slub streaks.

**Fitted sheet (çarşaf), procedural (`fitted_sheet`):**
- A closed 3 mm shell, 4 mm outside the mattress envelope. It follows the rolled top edge (r 0.025) and runs down the sides to 2 mm above the mattress
  bottom (the base top on B1), with corners rounded by the offset.
- 1 228 triangles, 347 KB with the duvet's texture set (a sheet material of its own is still to do).
- One per (width, mattress height): 0.225 / 0.23 / 0.235. Alternatively the engine scales its side height to the host mattress.
- Penetration into the mattress: 0. Each face's winding is set explicitly. A wrong cap winding rendered the sheet top black in the first top-view render;
  fixed.
- The duvet's checks now treat the sheet's outer surface as part of the mattress.

**Gates:**
- The coverage gate is dropped for the duvet, because covering the mattress side is the sheet's job. It is still reported, as not gated.
- Kept: zero penetration (mattress + sheet, raw and final mesh), frame clearance, hem outside the frame >= 0.05, floor rule, triangles <= 20 000.

| Duvet | sheet (m) | tris | GLB bytes | `down` | hem outside frame min (foot / L / R) | side hem highest / lowest (below mattress top) | foot hem highest / lowest | side / foot overhang | outer w x l x h | off-centre x / z | frame clearance raw / final | penetration | final self-x |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 90 | 1.376 x 1.551 | 9 492 | 528 924 | 0.0967 | 0.098 (0.117 / 0.098 / 0.100) | +0.008 / -0.093 | -0.003 / -0.020 | 0.202 / 0.162 | 1.330 x 1.523 x 0.227 | -0.8 / -1.6 mm | 0.110 / 0.077 | 0 | 770 |
| 160 | 2.076 x 1.651 | 11 946 | 582 912 | 0.0963 | 0.094 (0.115 / 0.103 / 0.094) | +0.010 / -0.095 | -0.003 / -0.020 | 0.203 / 0.166 | 2.030 x 1.628 x 0.226 | +2.3 / -1.7 mm | 0.106 / 0.072 | 0 | 842 |
| 180 | 2.276 x 1.651 | 12 508 | 595 276 | 0.0994 | 0.101 (0.115 / 0.101 / 0.107) | +0.007 / -0.095 | -0.008 / -0.020 | 0.201 / 0.165 | 2.227 x 1.625 x 0.229 | +1.2 / -1.4 mm | 0.111 / 0.077 | 0 | 1 079 |

- All gates pass. `seat - down` is >= 0.38 on every style.
- The side hem sits at about the mattress top level, 9-10 cm outside the frame face; only the foot corners droop, to about 9.5 cm below the mattress top.
- "final self-x" counts face pairs where the 6 cm shell crosses itself in corner folds. It is not gated, and nothing showed in the renders.

**Determinism:** duvet 160, Blender 5.2.2 arm64. Two in-process runs with `-t 1` and a process with default threads gave:
- raw sim `2c90b4273a341534c5c4837f4425abbf0993f8bc28ec6c522eccc31760d4f479`
- final vertices `849bac348e4da1063bc78090fcc92fadf99a5e32dc8b054a6f9367ff1862cdf8`
- GLB `898b521914a329b7176235682454e4e7e74c35100847ffc645612e8e44039599`
- fitted sheets 160: h225 `46ee43e2…`, h230 `18e442cd…`, h235 `cb2532e4…`

All are identical in both processes. Simulation ~11-22 s per width.

**Contract numbers for the re-derivation (wt-24c not touched):**
- side overhang 0.201-0.203 and foot overhang 0.162-0.166 (from the mattress edge);
- `down` 0.096-0.099;
- height above the rest plane = outer h - down ≈ 0.13 (loft 0.075 + crown 0.025 + turn-down band);
- **the support footprint starts 0.55 m after the mattress head end** (support l = L + 0.008 - 0.55), a new engine rule;
- off-centre at most 2.3 mm.

**Renders** (`/private/tmp/claude-501/b4e-renders/`). Each image shows the Kreativ screenshot left, then ahsap-karyola (wood frame), then
baza-kapitone (divan):
- `rev16-low-side.png`: the reference is a crop of k1;
- `rev16-three-quarter.png`;
- `rev16-top.png`;
- singles `fB-…-kside / k34 / ktop-…-pillows.webp`.

**Honest comparison:**
- **Now right:**
  - It is a thick slab lying on the mattress top, with no skirt.
  - The long edges stick out past the frame and droop only a little.
  - The frame and base sides are fully visible.
  - The foot corners droop into soft pointed tips.
  - The top view is a near-rectangle a bit wider than the frame, with the turn-down at the head and the pillows on the white sheet.
  - The white fitted sheet hides the mattress sponge on the baza bed.
- **Still different:**
  1. Ours reads **firm and board-like**. The Kreativ duvet billows: its edge roll is softer and fatter and droops unevenly along the side, and its near
     foot corner drops to about mid-frame. Ours drops ~9.5 cm and the long-side edge is almost straight.
  2. Our turn-down band is a **separate flat plank** with crisp edges. The Kreativ band is a soft fold that blends into the duvet.
  3. Our outline is straight. Kreativ's is slightly wavy.
  4. On our B1 beds the mattress sits on the base, so the white sheet shows as a tall white band between the duvet and the base. On MALM the mattress sits
     inside the frame. This is a bed difference, not a duvet one.
  5. The low-side camera does not reproduce k1's very low, close framing, so that comparison is only indicative.
  6. Pillows and cushions are placeholders; the flanged pillowcases are a later pillow task.
- **Next levers:**
  - softer bending (1) with a larger edge droop (`hemExtraM` 0.10-0.12) for the billow;
  - a stronger corner lift for an uneven near-corner drop;
  - a simulated turn-down: a second, shorter sheet folded over, instead of the plank.

## Rev 15 reference analysis (owner verdict on the pressure duvet: "olmamış")

Owner's two defects: (1) the reference (IKEA Kreativ) does not bring the duvet skirt back onto the bed frame, the skirt keeps travelling OUTWARD past the
frame so it reads full; (2) in ours the mattress / base step can still be read through the cloth.

Measured on `/private/tmp/claude-501/owner-reference-duvet.png` (1014 x 906 px; pixel positions x, y from the top left; metric values are estimates from
the frame's foot face, ~547 px for a ~1.6-1.7 m wide frame at the foot, i.e. ~3 mm/px near the foot, less towards the head; the camera is elevated ~35-40
deg, so vertical image distances are foreshortened):

- **Geometry of the view.** The headboard is upper right (x 515-930, y 180-505); the turn-down line under the pillows runs from (390, 355) to (895, 490),
  parallel to the headboard, so that is the head edge. The FOOT edge of the duvet runs from (55, 598) to (628, 860); the black band under it is the
  frame's FOOT face (top edge ~(118, 582)-(590, 835), bottom edge ~(125, 640)-(600, 875)). The camera stands in front of the foot, towards the bed side
  that appears lower right: that long side faces the camera ((628, 860)-(895, 490)); the far long side ((390, 355)-(55, 598)) is seen edge-on from above.
- **Side skirt slope from the top edge.** No crease marks the top edge anywhere: the plateau rolls into the skirt over a soft shoulder. On the far side
  the skirt is seen edge-on and reads nearly horizontal (a "wing", ~10-20 deg below horizontal at the foot end). On the foot face the skirt descends from
  the plateau to the frame-top line over a shaded band of ~40-60 px, a steep but not vertical fall (~60-75 deg from horizontal) with an outward belly.
  On the near long side the skirt covers the frame entirely down to the silhouette; no frame side face is visible.
- **Hem outside the frame's outer face.** At the far foot corner the hem tip (55, 598) is ~63 px outside the frame's corner (118, 582): about **15-20 cm
  outside the side face**, roughly at frame-top height (16 px lower, ~4-6 cm below the frame top). Along the foot the hem runs on or just outside the
  frame top edge (0-5 px, ~0-2 cm outside) and never tucks under it. On the near long side the frame's side face is hidden completely.
- **Hem height relative to the frame top.** Foot: at the frame top (within ~1-2 cm). Far foot corner (wing): ~4-6 cm below the frame top, floating
  outward. Near foot corner: the pointed tip (628, 860) drops to ~15 px above the frame's bottom corner (600, 875), i.e. most of the frame height (~12-15 cm
  below its top). The hem is NOT level: a wing on one side, a hanging point on the other.
- **The wing on the left.** The far side's skirt sticks out sideways almost horizontally, its edge a ~8-10 px thick rounded rim (~2.5-3 cm quilt edge),
  widest at the foot corner and tapering towards the head.
- **Pointed foot corner.** The near foot corner forms one pointed tip hanging lower than the hem beside it, with soft diagonal shading (no pleats, no
  tight folds).
- **No mattress / base break anywhere.** No horizontal crease, step or change of shading at mattress-bottom height on any visible part of the skirt; the
  mattress is not visible at all. The only visible bed parts are the frame's foot face below the hem and the headboard.
- **Turn-down band at the head.** A folded-back band of ~25-35 px (~10-15 cm) across the full width under the pillows, ending in a clean edge line.
- **Top.** Perfectly smooth, no wrinkles, only a broad light gradient. The duvet reads 2.5-4 cm thick at its edge.

Consequences: the skirt must lean OUTWARD and end free in the air outside the frame (15-20 cm at the corners), be thick and smooth, and never follow the
bed's own shape (no step can print through if the cloth never meets the bed). Rev 15 drapes the cloth over an invisible smooth "tent" (plateau = mattress
top + loft, rounded shoulder, straight outward slope ending well outside the widest frame face); the real bed is used only for the checks. Our B1 beds
differ from the reference's low frame: the mattress sits ON the base (0.225-0.235 m of mattress side above the frame top), so covering the mattress side
forces the hem lower than in the reference, and the outward travel must come from the slope, not from a near-horizontal wing alone.

## Rev 15 tent drape: method, results, honest comparison

Status: duvet default in `gen_cloth_drape.py` (`collider: "tent"`). It supersedes the rev 2 pressure duvet in section 0, which the owner rejected. The
bedspread is unchanged (single sheet on the bed envelope, r 0.30).

Method:
- **Collider = an invisible tent, never the bed** (`tent_profile`, `tent_collider`). The plateau is the mattress top + 0.03 loft. The shoulder is a
  circular arc of r 0.06 leaving the plateau horizontally. Below it the side runs straight outward-and-down until, 0.29 m below the mattress top, it is
  0.15 m outside the widest frame face (sides, 67 deg from horizontal) and 0.04 m outside the foot face. The foot reaches its offset inside the shoulder
  arc, so its face below that is vertical: only 0.06 m outside the mattress, 0.052 m outside the frame face. Corners are elliptic arcs (side offset x,
  foot offset z). The tent extends 0.6 m past the head end, so the side skirt next to the headboard behaves like the rest of the side.
- **The real bed is used only for the checks**: penetration, frame clearance, floor rule and hem-outside-frame, all on the raw sheet and on the final mesh.
- **Cloth**: a stiff, thick single sheet: bending 3 (was 0.15), tension 15, mass 0.15, friction 10, 150 frames, grid 0.03. The inner top is pinned flat
  and only the corners get a small seeded lift, so the top is smooth. The two foot corners are rounded r 0.12, which keeps the tips above the floor rule.
  The sheet reaches the hem depth along the tent plus 0.05 extra (`hemExtraM`).
- **Post-process**: planar dissolve, collapse decimate only on the flat top (target 9 000), then **solidify 2.5 cm inward** (offset -1). The thick rounded
  rim reads as a quilt edge; the inner surface goes into the tent space, never into the bed.
- **New gates**:
  - `hemOutsideFrame`: the minimum horizontal 2D distance from every hem vertex (sides, corners, foot; head row excluded) to the widest frame footprint,
    >= 0.05 m.
  - `printThrough`: the largest bend between neighbouring quads of the straight skirt in a ±3 cm band around the deepest mattress bottom, <= 20 deg. A
    control band 9-15 cm below the top is reported next to it; a mattress / base step would show as a band value far above the control.

| Duvet | sheet (m) | tris | GLB bytes | `down` | coverage margin | hem outside frame min (foot / L / R) | print-through band / control (deg) | side / foot overhang | outer w x l x h | seat - down min (dosemeli) | frame clearance (raw / final) | penetration raw / final | off-centre x / z | final-mesh self-x |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 90 | 1.756 x 2.304 | 12 072 | 1 022 168 | 0.4281 | 0.062 | 0.054 (0.059 / 0.057 / 0.054) | 16.3 / 16.2 | 0.241 / 0.268 | 1.406 x 2.177 x 0.469 | 0.052 | >= 0.045 / 0.022 | 0 / 0 | -2.3 mm / -0.6 mm | 457 |
| 160 | 2.456 x 2.404 | 14 152 | 1 067 932 | 0.4453 | 0.0596 | 0.059 (0.059 / 0.086 / 0.075) | 16.0 / 19.8 | 0.239 / 0.276 | 2.103 x 2.285 x 0.487 | 0.035 | >= 0.045 / 0.021 | 0 / 0 | -8.1 mm / -0.7 mm | 316 |
| 180 | 2.656 x 2.404 | 14 660 | 1 079 104 | 0.4339 | 0.0577 | 0.055 (0.058 / 0.057 / 0.055) | 17.8 / 12.7 | 0.248 / 0.272 | 2.320 x 2.281 x 0.476 | 0.046 | >= 0.045 / 0.022 | 0 / 0 | -1.1 mm / -0.7 mm | 461 |

All gates pass for 90 / 160 / 180. The "final-mesh self-x" column counts face pairs where the 2.5 cm solidify crosses itself inside tight corner folds.
It is not gated for an open sheet, and nothing showed in the renders. With `hemExtraM` 0.04 the 180 failed coverage (4.4 cm), so the default is 0.05.

Determinism (duvet 160, Blender 5.2.2 arm64): one process with `-t 1` run twice gave, both times,
- raw sim `a6c438754709b39e9e0cbc55feeed0918fed47b7fbce179b464a9f37e7af3017`
- final vertices `8637a31910faa37d5add8cc00e19651e38db5c32cd67acec0206def567c2ada3`
- GLB `4dbfbce89e4795cee129ab21eb2a24155986b4bd4cebf41d96356461351a1560`

A process with default threads gave the same three hashes, and an earlier tuning process with the same settings gave the same GLB. Simulation 31-54 s.

Contract numbers this gives (for re-deriving the 4c CHECK and the centring decision; wt-24c not touched):
- side overhang 0.239-0.248 m, foot overhang 0.268-0.276 m: both above the current `<= 0.15` CHECK;
- `down` 0.428-0.445 m;
- height above the rest plane = loft 0.03 + cloth gap (outer h - down = 0.041-0.042);
- off-centre at most 8.1 mm in x and 0.7 mm in z: the asymmetric-flare problem of rev 2 is gone, because the tent is symmetric and the seeding is small.

Renders (`/private/tmp/claude-501/b4e-renders/`):
- `rev15-match-side-by-side.png`: reference left, ours from the same 3/4 foot camera right;
- `rev15-side-vs-reference-crop.png`: reference crop of the far-side wing, ours from a low side camera;
- `rev15-foot-vs-reference-crop.png`: reference crop of the foot face, ours from a low foot camera;
- singles `kB-…-match/side/foot/corner…` and `k90-…-match…`; `reference-match.png` is the new match render.

Honest comparison:
- **Better than rev 2 and what the owner asked for.** The skirt no longer comes back onto the frame: it leaves the mattress over a rounded shoulder, leans
  outward and ends free outside the frame on every side (>= 5.4 cm, 7.5-8.6 cm on the long sides at 160). From the reference camera the near foot corner
  hangs as one pointed tip and the far foot corner sticks out as a wing, as in the reference. The base shows below the foot hem. No mattress / base step
  is visible in any view: the cloth never meets the bed, and the print-through band is no worse than the control band.
- **Still different:**
  1. The reference reads as a soft, thick, pillowy quilt with large-radius shading. Ours reads as a thick but **flat-faced, fairly stiff cloth**: the skirt
     faces are near-planar, so the low side view looks like a box valance.
  2. The skirt shows **fine vertical striations** (the plain-weave normal map, more visible on the vertical faces than on the top); the reference has none.
  3. The reference foot hem sits at the frame top over a **short** fall. Our B1 mattress sits on the base, so our skirt must fall 0.29 m: longer, and less
     base shows. The reference's long-side wing is nearly horizontal; ours slopes at 67 deg, and steeper slopes look worse than this one, not better.
  4. There are small crumples at the hem near the corner tips.
  5. No turn-down band at the head (owner: not now); the pillows / cushion are placeholders.
- **Next levers, if the owner wants to go further:**
  - a fuller tent belly: a convex skirt curve instead of a straight slope, for the pillowy shading;
  - a softer or no normal map on the skirt (needs a material change: the same texture is used on the top);
  - a larger shoulder radius, 0.10-0.12.

## 0. Update (rev 2, owner decisions 2026-11-14): the PRESSURE duvet is now the duvet default

Owner decisions: (1) try a pressure (inflated) duvet for a filled shoulder and an outward flaring skirt; (2) bedspread foot corner r 0.30 accepted;
(3) the contract changes and "simulate once on 4.2.3, freeze the 12 meshes by sha256" accepted; (4) no head turn-down for now. Sections 1-13 below describe
the single-sheet prototype (rev 1) and stay valid for the BEDSPREAD (unchanged); for the duvet this section supersedes them where they differ.

Method (duvet, `yorgan-nevresim` defaults in `gen_cloth_drape.py`):
- The sheet becomes a closed thin pillow (`pillow_sheet`): top layer = the sheet, bottom layer = a copy of every non-seam vertex, the boundary is the shared
  seam, outward normals; the top starts 1 cm above the bottom.
- Pinned: the BOTTOM layer's inner part (mattress footprint inset 0.10) and the seam's head row; the top layer is free to loft.
- Cloth pressure: `use_pressure`, `uniform_pressure_force` 0.5, `pressure_factor` 3, `use_pressure_volume` with `target_volume` = sheet area x 0.05.
- Internal springs (`use_internal_springs`, max length 0.06, stiffness 20, normal check) act as the baffles of a real duvet. Without them the bag balloons:
  force 3 without springs domed 0.20 m and pulled the hem up until the mattress showed; force 8 crashed.
- Grid 0.03; `rollM` 0.09: the sheet is 0.07 m larger per side than the rev 1 duvet, because the loft and the flare take up length.
- Export only the TOP layer; the bottom layer only carries the air in the simulation. On the closed two-layer shell the layers cross inside the hang (1 232
  face-pair crossings, which render as dark / see-through spots, seen in the corner view). Self collision prevents the crossings but made the sheet slide and
  never settle (7-20 mm/frame, the hem pulled up to the mattress top on one side, one width crashed): rejected.
- Post-process: planar dissolve, then a collapse decimate restricted to a "flat" vertex group (the top inset 0.15 from the shoulders, so no chord on the
  curved shoulder can cut into the bed), target 9 000 surface triangles, then solidify 6 mm.
- New checks on the FINAL mesh (vertices, edge midpoints, face centroids): mattress penetration, frame clearance, BVH self-intersections (gated for a closed
  shell); recorded in `report.json` -> `facts.postMesh`.

Results (all gates pass; Blender 5.2.2 arm64):

| Duvet | sheet (m) | triangles | GLB bytes | loft | coverage margin | realDrop L / R / foot | `down` | outer w x l x h | side / foot | seat - down min | clearance sim / final | final penetration / self-x | placement error x / z |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 90 | 1.68 x 2.298 | 17 332 | 1 137 892 | 0.026 | 0.089 | 0.403 / 0.377 / 0.383 | 0.4032 | 1.264 x 2.218 x 0.435 | 0.170 / 0.308 | 0.077 | 0.0078 / 0.0078 | 0 / 0 | **+53.8 mm** / -1.0 mm |
| 160 | 2.38 x 2.398 | 18 552 | 1 164 732 | 0.026 | 0.079 | 0.386 / 0.398 / 0.382 | 0.3977 | 2.124 x 2.293 x 0.430 | 0.250 / 0.283 | 0.082 | 0.0079 / 0.008 | 0 / 0 | +22.3 mm / -1.0 mm |
| 180 | 2.58 x 2.398 | 18 564 | 1 164 996 | 0.027 | 0.075 | 0.419 / 0.430 / 0.386 | 0.4300 | 2.327 x 2.246 x 0.463 | 0.251 / 0.236 | 0.050 | 0.008 / 0.009 | 0 / 0 | -4.1 mm / -1.0 mm |

Determinism: duvet 160, one process with `-t 1`, run twice with the scene rebuilt: raw sim
`0738042d875ed85a7c61a3a021141b6cba4c52a7ee114fd5828b7d6d70ed32d8`, final vertices `8f9d9df58fed7688866e79f76f6658f48db81c669f0176ac103614e91a0ca779`,
GLB `12a3e7e42c099144ea8a020ede1f69d436096fb7eed42e1de5816411c6b3b088` in both runs, and the same three hashes from a second process with default threads.
The raw sim hash also equals an earlier tuning run with the same simulation settings (a third process). Simulation 34-43 s for the 160 (the bag doubles
the vertices).

Triangle budget: 17.3-18.6k of 20k; the collapse target (9 000 surface triangles before the solidify) holds it independently of the width.

Reference comparison: side by side `/private/tmp/claude-501/b4e-renders/reference-match-side-by-side.png` (reference left, ours right); ours alone
`reference-match-pressure.png`.
- Now matching: a filled duvet with a rounded shoulder; the skirt flares away from the base instead of hugging it; the foot corners are pointed, uneven and
  flare outward; the top is smooth.
- Still different: our skirt is longer, so the dark base shows less than in the reference (whose frame is taller and whose hem stops higher; a smaller
  `rollM` / drop would show more base but lowers the coverage margin, now 7.5-8.9 cm against the 5 cm gate). The top has a fine wrinkle texture (normal
  map + loft ripple); the reference top is smoother. No turn-down (owner: not now); pillows / cushion are placeholders (later pillow task). One or two
  tiny grey marks remain at the shoulder in the low corner view (sub-centimetre).
- **New contract finding: the flare is asymmetric**, so the bbox centre is off the support (mattress) centre in x by 22 mm (160) and 54 mm (90). With the
  engine centring the bbox, the 90 duvet would sit 5 cm to one side. Options: (a) a per-asset `supportOffsetX` in the drape metadata (one more column);
  (b) centre drape GLBs on the support instead of the bbox ("support centred" for drape guests); (c) mirror-symmetric seeding (looks artificial).
  Recommended: (b), since the drape metadata already describes the support.
- Contract numbers that change against rev 1: duvet `down` 0.398-0.430; height above the rest plane = loft ~0.026 + 0.006; duvet side 0.17-0.25 and foot
  0.24-0.31. **The foot 0.308 (90) and the sides 0.25 exceed the 4c CHECK `<= 0.15`**: widen it to `<= 0.35` for the pressure duvet.

Status: prototype, 2026-11-14. Branch `feat/cv2-24-b2-gen-bedding`. Not wired into `gen_bedding.py`; the B2 generator, its receipts, the folded models
and the tests are unchanged (`python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_*.py'`: `Ran 226 tests ... OK (skipped=3)`; Blender
5.2.2 is installed at `/opt/homebrew/bin/blender`, so the Blender generation tests ran, they were not skipped). Script:
`tools/catalog-cv216/blender/cloth_drape/gen_cloth_drape.py`.

Why: the owner's verdict on the rev 13 swept skirt was "olmamış"; the target is a thin, limp white duvet with a smooth top, natural irregular folds over the
edges, soft vertical creases on the sides and pointed, uneven foot corners, the mattress side covered and the base partly visible below the hem (reference
screenshot, used only as a visual target, no asset copied).

Sizing (owner decision D9 stands): the model is an **oversized idealised sheet per bed width**, not the real retail size; the real size stays in the name
only. Sheet `Wp = Wm + 2 (drop + 0.02)`, `Lp = Lm + 0.008 + drop + 0.02`, `drop` = 0.30 (duvet) / 0.38 (bedspread); the 0.02 is what the rolled mattress
edge takes. The hem is NOT forced level: the corners hang lower and pleat. Coverage is asserted on the settled mesh (section 1, gates).

## 1. Approach (what the script does)

1. **Sheet**: a quad grid (`gridM` 0.025) of the idealised size, head edge at the mattress head end `z0`, 12 mm (duvet) / 8 mm (bedspread) above the
   mattress top, centred in x. The two FOOT corners are rounded (`cornerRadiusM` 0.08 duvet, 0.30 bedspread) to keep the corner tips off the floor of the
   lowest bed; rounding the head corners too was tried and rejected (it lifts the side hem next to the headboard and coverage fails). The plane's own metric
   UVs ride through the simulation and the post-process unchanged (continuous weave texture, no re-UV). The bake should store METRIC UVs (`x`, `z - z0` in
   metres) and the export divides by the look's `tileM`; today the script divides by the colourway's `tileM` before baking, which is only correct while one
   mesh serves one look.
2. **Colliders: one conservative envelope per width** (the same GLB serves all four B1 styles of a width). In a space where the mattress top is `y = 0` (the
   rest plane, as the engine seats the guest) and the foot edge is the shared bed `zmax`: the B1 mattress shape of the deepest mattress (0.235): planar side
   walls with sharp vertical corners and only the four TOP edges rolled (r 0.025, the B1 `edgeRadiusM`, as `gen_bed.puffed` builds it; the quilt dimples are
   left out, they only remove material and would print through a thin cloth), plus every `gen_bedding.frame_boxes` box of all four styles shifted by
   `-topY` (the pure mirror of `gen_bed.build_bed` that the B2 Blender test checks against the real builder; tubes become boxes = conservative), plus the
   highest floor (`-0.48`, the lowest bed). All four styles share `z0`, `z1`, `zmax` (asserted). A first version bevelled all twelve mattress edges; the
   vertical corners were then ~10 mm inside the real sharp corner, so it was replaced (advisor review) and every number below is from the sharp-corner collider.
3. **Cloth physics** (factory startup, headless, frame stepping with `scene.frame_set`): a mass vertex group pins the inner top (mattress footprint inset
   0.10) and the head row over the mattress, so the top stays flat and close and the sheet cannot slide footward; seeded (`seed_of(leaf-member)`)
   low-frequency vertical waves on the overhang band (`perturbM` 0.025, wavelength ~0.30, ramp 0.20) plus a seeded lift of the free corners give the overhang
   a little excess rest length, which is what produces the irregular creases and the uneven corners. 150 frames, quality 10, collision quality 4, no self
   collision.
4. **Post-process** (deterministic Blender modifiers, evaluated once): planar dissolve 0.5 deg (only the exactly flat pinned top loses vertices; every
   simulated fold vertex is kept) + triangulate, then solidify 8 mm (duvet) / 4 mm (bedspread), offset +1 (grows outward from the simulated surface), rim
   on, even offset OFF (even offset exploded on decimated slivers: outer bboxes of 1.1-6.5 m in runs vE-vH).
5. **Normalise**: translate so min y = 0, centre x / z on the bbox; `down` = the mattress top above the origin (= the deepest point, a corner tip).
6. **Facts and gates** (report.json; the script exits 3 when a gate fails): coverage margin (the highest hem vertex over both sides incl. their head ends,
   the foot and the corners, below the bottom of the deepest mattress) >= 0.05; clearance to every frame box of every style >= 0.005; **exact penetration
   into the B1 mattress shape** (sharp vertical corners, rolled top edge via `gen_bed.edge_drop`) checked at every vertex and every edge midpoint of the
   settled sheet = 0; `down <= min(topY) - 0.02 = 0.46` (the engine's floor rule on the lowest style); triangles <= 20 000. Also: realDrop per side, hem
   heights, the engine placement error, `seat - down` per style.
7. **Export** through `gen_bedding.export_model` (holder material, baked fabric textures, `KHR_materials_sheen`, `patch_glb`): the same material contract as
   B2.
8. **Renders** on the real B1 bed (`gen_bed.build_bed`), placed by the engine rule, optional pillows (`gen_bedding.pillow_mesh`, plain factor materials,
   lying on the cloth, not simulated) and one dark cushion.

Geometry depends only on (leaf, width): **12 simulations cover the 72 draped assets**; the colourway only changes textures (and, with metric UVs, the tile).

## 2. Parameters tried (160 duvet unless noted; Blender 5.2.2, M4 Pro; earlier rows used the all-edges-bevelled mattress collider)

| Run | Size | Key changes | Outcome |
|---|---|---|---|
| t1 | real 200x220 | first spike: bending 0.3, compression 8, perturb 0.01, grid 0.025, single surface | runs and settles (~1 mm/frame); side hem at -0.18..-0.20, **mattress sponge visible (4-5 cm)**; sides stiff and flat |
| vA / vB / vD | real | perturb 0.03-0.04, bending 0.05-0.3, compression 1-5, vB self collision | side hem still -0.18: a real 200 wide sheet cannot cover the 0.235 mattress; self collision 1.3x slower, no visible gain |
| vC | 221x231 | real size scaled up to cover | covered (hem -0.284..-0.30) but square corner tips drop 0.436 |
| vE-vH | ideal | + collapse decimate 9 000 + solidify, even offset ON | **solidify even-offset spikes** (bbox h 1.14 m, bedspread l 6.5 m): rejected |
| vI | ideal | even offset off | bbox sane; square corner tip drop 0.47: `seat - down` 0.009 on dosemeli (< 0.02) |
| vJ | ideal | all 4 corners rounded r 0.20 | head-end side hem lifted to -0.10: **coverage fails**; only the foot corners are rounded from here on |
| vK / vL | ideal | foot r 0.20 / 0.12, bending 0.02, compression 0.5 | covered; many small regular hem ripples (tablecloth look) |
| vM-vP | ideal | bending 0.05-0.3, compression 2-4, foot r 0.08-0.20, corner lift 0.06 | stiffer (0.15-0.3) gives the reference's few soft folds and a pleated pointed corner; vP not settled at 90 frames (3.7 mm/frame) |
| vQ / vR | ideal | 150 frames; bending 0.3 / 0.15 | settled (0.7-1.1 mm/frame = collision-distance jitter) |
| vT | ideal | grid 0.02 + planar + collapse to 9 400 | 6.7k triangles, hem detail lost (jagged): rejected |
| **vS = duvet defaults** | ideal | grid 0.025, bending 0.15, compression 3, perturb 0.025 / 0.30, foot r 0.08, 150 frames, planar 0.5 deg, solidify 8 mm | chosen |
| bedspread, foot r 0.15 | ideal | mass 0.08, bending 0.05, compression 2, solidify 4 mm | covered, but the corners **lie on the lowest floor** (realDrop 0.474 everywhere = floor - gap); since the same GLB ships on the higher beds, the tips would look flattened against a floor that is not there: rejected |
| bedspread foot r sweep (sharp-corner collider) | ideal | r 0.25 / 0.30 / 0.35 on 90, 160, 180 | r 0.25: `down` 0.463 > 0.46, **floor gate fails** on all three; **r 0.30: passes** (down 0.434-0.440); r 0.35 passes (0.421-0.425). **Chosen: r 0.30**, the smallest passing |

## 3. Results of the defaults (sharp-corner collider, all gates pass)

| Asset (leaf, width) | sheet (m) | triangles | GLB bytes | coverage margin | realDrop L / R / foot | `down` | outer w x l x h | side / foot (metadata) | seat - down min (dosemeli) | min frame clearance | mattress penetration |
|---|---|---|---|---|---|---|---|---|---|---|---|
| duvet 90 | 1.54 x 2.228 | 9 960 | 975 704 | 0.0674 | 0.378 / 0.378 / 0.416 | 0.4166 | 1.079 x 2.012 x 0.437 | 0.077 / 0.097 | 0.063 | 0.008 | 0 of 17 003 points |
| duvet 160 | 2.24 x 2.328 | 12 348 | 1 028 240 | 0.0685 | 0.411 / 0.418 / 0.401 | 0.4181 | 1.769 x 2.112 x 0.438 | 0.072 / 0.096 | 0.062 | 0.0079 | 0 of 25 707 |
| duvet 180 | 2.44 x 2.328 | 10 804 | 994 272 | 0.0645 | 0.418 / 0.421 / 0.343 | 0.4210 | 2.003 x 2.107 x 0.441 | 0.089 / 0.094 | 0.059 | 0.008 | 0 of 27 979 |
| bedspread 90 | 1.70 x 2.308 | 15 716 | 781 232 | 0.1506 | 0.434 / 0.430 / 0.432 | 0.4342 | 1.071 x 2.050 x 0.447 | 0.073 / 0.130 | 0.046 | 0.0059 | 0 of 19 013 |
| bedspread 160 | 2.40 x 2.408 | 18 276 | 837 556 | 0.1437 | 0.435 / 0.440 / 0.418 | 0.4403 | 1.831 x 2.106 x 0.453 | 0.103 / 0.087 | 0.040 | 0.006 | 0 of 28 041 |
| bedspread 180 | 2.60 x 2.408 | 19 348 | 861 140 | 0.1476 | 0.429 / 0.428 / 0.438 | 0.4377 | 1.969 x 2.103 x 0.450 | 0.072 / 0.087 | 0.042 | 0.006 | 0 of 30 385 |

- The straight side hem hangs at about -0.30 (duvet) / -0.385 (bedspread), i.e. the idealised drops; the corners fall to ~0.42 / ~0.44, the
  "drooping corners" of the reference. The 100 / 120 / 140 widths were not run; they sit between 90 and 160.
- Engine placement error (support at `z0`, product centre by the engine rule vs the simulated one): x within +-8.1 mm, z -2.5..-5.8 mm. The cloth's head
  corners swing 3-12 mm past `z0` beside the headboard, which is where the z error comes from.
- Real-size comparison (duvet 180 at the retail 220x240): coverage margin **-0.056**, the sponge strip shows. The real size cannot be the model.

## 4. Determinism evidence

Blender 5.2.2, arm64 (M4 Pro). Each "run" rebuilds the scene from factory settings (fresh objects, fresh point cache):

| Asset | Run | threads | raw settled sheet sha256 | post-processed vertices sha256 | GLB sha256 | sim s |
|---|---|---|---|---|---|---|
| duvet 160 | process A run 1 | `-t 1` | ccdf06cf63a07e17febd323cd17936fd287a5ad90ac8e1d4d45fd903c53410b7 | a4b9bc543c4972a343a22cfd7b8597edaf00710989fccb27a62e57a1b75530e8 | 1339f144352f4272203d842208cb97296de4443faa1f261507624151f36dade5 | 33.3 |
| duvet 160 | process A run 2 | `-t 1` | same | same | same | 33.9 |
| duvet 160 | process B | default (12) | same | same | same | 29.3 |
| duvet 160 | gate run g-d160 (4 Blender processes in parallel) | default | - | - | 1339f144352f... | 55.8 |
| bedspread 180 | process C run 1 / run 2 | `-t 1` | 92ec48e0748c509b907cf0edad8b8a6bead4349e20e9edbfae72e0624af90c4c | 29ddf5a8426b9386fb85baa27efcc5464837b71b8dc36fd5cb000599b2bf6493 | ddbbb8461451f46eb7cb17e3f13bbad22f1d5b56d4d466278640f739af4bb0f8 | 45.9 / 46.1 |
| bedspread 180 | process D | default (12) | same | same | same | 273.7 (!) |
| bedspread 180 | sweep run g-b180-30 (parallel) | default | - | - | ddbbb8461451... | 44.0 |

The whole chain (sim, planar dissolve, triangulate, solidify, export, patch) is byte-identical across in-process repeats, processes and thread counts on one
build / architecture. The same was seen with the earlier collider (four processes, GLB 24853ded9169...). Note the multi-threaded bedspread run took 274 s
against 46 s single-threaded: **use `-t 1`** for the bake.

What this does NOT show, and the contract proposal:
- **5.2.2 vs 4.2.3 will differ** (different solver builds), and **arm64 vs the server's x86_64 will differ** (floating point): byte identity holds only
  within one image on one architecture. Nothing in this prototype was run on 4.2.3.
- Proposal: **simulate once on the pinned `renoda/blender:4.2.3` image, bake the 12 settled post-processed meshes to a frozen source** (e.g.
  `cloth-drape-v1/<leaf>-<width>.json` or `.npz`: vertices, faces, metric UVs; each pinned by sha256 in a manifest), and make asset generation a pure,
  deterministic step from the baked mesh (normalise, export, textures, receipts, gates). Re-running the sim on the same image must reproduce the baked sha
  (checked on the image, not on the Mac runner). The 72 assets then never depend on the solver at generation time.

Server command (owner's SSH pane, the same shape as `gen_bedding.py`; the work dir needs `cloth_drape/gen_cloth_drape.py` next to the parent scripts and
inputs):

    docker run --rm --network none -v ~/catalog-gen/cv216-24b:/work renoda/blender:4.2.3 \
      env PYTHONHASHSEED=0 blender -b --factory-startup -t 1 -P /work/cloth_drape/gen_cloth_drape.py -- \
        --leaf yorgan-nevresim --member 160 --out /work/cloth-bake/yorgan-nevresim-160 --runs 2

(no `--allow-other-blender`; the script refuses a Blender other than 4.2.3 without it).

## 5. Blender API used, 4.2.3 vs 5.2.2

Everything below was verified on 5.2.2 only (RNA dump of `ClothSettings`, `ClothCollisionSettings`, `CollisionSettings`); every item exists since 2.8x
(`bending_model` since 2.82, `Sheen Weight` on the Principled BSDF since 4.0, which B2 already relies on), so no API break is expected on 4.2.3, but it must
be confirmed by the first server run:

- `ClothSettings`: `quality`, `mass`, `air_damping`, `tension_stiffness`, `compression_stiffness`, `shear_stiffness`, `bending_stiffness`,
  `bending_damping`, `bending_model = "ANGULAR"`, `vertex_group_mass`, `pin_stiffness`;
- `ClothCollisionSettings`: `use_collision`, `collision_quality`, `distance_min`, `use_self_collision`, `self_distance_min`;
- `CollisionSettings` (collider modifier): `thickness_outer`, `thickness_inner`, `cloth_friction`, `damping`, `use_culling`;
- cloth `point_cache.frame_start / frame_end`, `scene.frame_set` stepping, `bpy.data.meshes.new_from_object(ob.evaluated_get(depsgraph))`;
- modifiers: `DECIMATE` (`decimate_type = "DISSOLVE"`, `angle_limit`, `use_dissolve_boundaries`), `TRIANGULATE` (`quad_method = "FIXED"`,
  `ngon_method = "BEAUTY"`), `SOLIDIFY` (`thickness`, `offset`, `use_rim`, `use_even_offset`, `use_quality_normals`);
- `bmesh.ops.create_cube`, `bmesh.ops.bevel` (`affect = "EDGES"`).

Expected difference: the solver itself (numerics, default substeps); that is why the bake runs on 4.2.3 and the numbers above will move slightly there.

## 6. Contracts: kept, changed, renegotiated

| Contract | Status |
|---|---|
| GLB static mesh, one fabric primitive, `KHR_materials_sheen`, baked textures, doubleSided | **kept** (same exporter path) |
| origin bottom-centre, min y = 0, bbox centred x / z | **kept** (normalise); the support centre is off the bbox centre by <= 8.1 mm (x) / 5.8 mm (z): needs a tolerance (proposal 1 cm) or a `supportOffset` in the drape metadata |
| support footprint (W + 0.025) x (L + 0.008) | **kept as the engine number** (the cloth lies on the mattress; the engine footprint rule is unaffected) |
| rest plane = `down` above the origin | **kept in meaning, value changes**: `down` = mattress top above the origin = the deepest corner tip, 0.417-0.421 (duvet) / 0.434-0.440 (bedspread), no longer the pinned 0.30 / 0.38; per asset, from the baked mesh |
| outer h = thickness + down, thickness 0.055 / 0.010 | **renegotiate**: the cloth top is 0.012 + 0.008 = 0.020 (duvet) / 0.008 + 0.004 = 0.012 (bedspread) above the rest plane (a thin sheet, as in the reference). The 4c consistency rule `|height - down - thickness| <= 0.005` holds with these thickness values |
| level hem (hemSide / hemFoot level, sides = foot) | **dropped** (the reference shows uneven corners); replaced by the **coverage gate** (>= 0.05 below the deepest mattress bottom everywhere except the head row; measured >= 0.0645) |
| outer w = support w + 2 side, outer l = support l + foot (pinned reach 0.075 / 0.055) | **changes**: side / foot measured per width (duvet side 0.072-0.089, foot 0.094-0.097; bedspread side 0.072-0.103, foot 0.087-0.130) |
| <= 20 000 triangles | **kept**: duvet 10.0-12.3k, bedspread 15.7-19.3k; the 180 bedspread is the tightest at 19 348 (gate in the script) |
| <= 4 MB | **kept** (0.78-1.03 MB) |
| frame clearance >= 5 mm against all four styles | **kept by construction** (collider union): 7.9-8.0 mm duvet, 5.9-6.0 mm bedspread (the cloth collision distance); penetration into the exact mattress shape 0 |
| floor: `seat - down >= 0.02` else the folded fallback | **passes on all four styles** for every simulated asset (min 0.040 on dosemeli, bedspread 160) |
| determinism (byte-identical on the pinned image) | holds within one build / arch (section 4); production via the bake-once contract |
| folded models | **unchanged** (not touched) |
| listing size = outer bbox | now **varies per leaf and width, not per bed style** (one GLB per width) and not per colourway |
| `drape-v1.json` | becomes **generated from the baked meshes** (measured side / foot / down per width), version 4; the drift check compares against the baked manifest instead of the size table |
| 4c migration CHECKs | `0 <= side, foot <= 0.15` holds (max 0.130); `0 < down <= 0.6` holds; `down < bounds_height` holds; only the values change |
| engine support footprint, `supportFootprintOf` | unaffected |
| fixtures (fit-matrix-24b2.json, explicit-size-matrix-24b2.json) and the 66-D parity rows | **regenerate** (outer w / l / h and drape values change); explicit sizes (names, real sizes) unchanged |
| watertight | solidify with rim should give a closed shell; not yet asserted (add `is_watertight` on the baked mesh) |

## 7. Collider: per-style vs a generic envelope per width

The same duvet GLB is used on all four bed styles of a width, so per-style simulation would give four GLBs per asset (4x the assets, a style-dependent pick,
a schema change) or would have to pick one style and risk penetrating the others. **Proposal: the envelope per width** (used here): the deepest B1 mattress
shape plus the union of the frame boxes of all four styles, aligned at the mattress top and the foot edge exactly as the engine places the guest. By
construction the cloth clears every style (>= 5.9 mm, 0 mattress penetration); on the styles whose frame is narrower or lower it hangs a few mm off the
frame (invisible). On the open metal frame the cloth does not swing in under the rail (it behaves as if the base were solid), which also looks right for a
made bed.

## 8. Run time on this machine (M4 Pro, 12 cores)

- One simulation alone: duvet 160 **29-34 s** (`-t 1` or default threads), bedspread 180 **46 s** with `-t 1` but **274 s** with default threads (thread
  contention in the solver); 30-56 s when four Blender processes run in parallel. Post-process + export ~1.5 s per asset; texture synthesis as in B2.
- Production: 12 simulations ~7-10 min single-threaded (can run 4 in parallel), plus the B2 per-asset export / texture / render work for 72 draped assets
  (the renders dominate: 30-85 s each at 48 samples here). Budget 2x on the server.

## 9. Reference comparison (honest)

Render in the reference's terms: `/private/tmp/claude-501/b4e-renders/reference-match.png` (160 duvet, baza-kapitone antrasit, two pillows, one dark
cushion, 3/4 foot-corner view, soft indoor light, no sun).

What matches: a dark box base partly visible below the hem; white thin cloth; a smooth top lying close to the mattress; the mattress side fully hidden; a
roughly even side hem; foot corners that fall lower than the hem, pleat and differ left vs right; no machined level edge.

What does not (yet): the reference cloth leaves the mattress edge with a soft rounded shoulder and flares slightly outward (a filled duvet); ours drops
nearly straight down close to the base, so it still reads more like a sheet / bedspread than a duvet. The reference has a turn-down under the pillows, ours a
flat head end. Our hem has small high-frequency waves (perturbation on a 2.5 cm grid). The reference corners point outward more strongly. Pillows and the
cushion are placeholders (the reference's flanged pillowcases and plain cushions are a later pillow task, not done here). Next tuning candidates: a pressure
duvet (Blender cloth `use_pressure` on a closed thin pillow-shaped sheet) for the shoulder and flare, a lower perturbation amplitude, a turn-down band.

## 10. Product structure (owner question on a combined "nevresim takımı")

The simulation does not depend on it: the drape geometry is per (leaf, width). A combined set (duvet cover + 2 pillowcases) would only add pillowcase GLBs
and a set product grouping them; the duvet mesh, its baked source and the contracts above stay the same.

## 11. Risks

1. Solver drift 5.2.2 / 4.2.3 and arm64 / x86: handled by the bake-once contract (section 4).
2. Shape regressions are invisible to hashes: the gates (section 1.6) and the review renders guard them.
3. The 180 bedspread is 652 triangles below the budget; a finer grid or a change of the corner radius can cross it (the gate catches it).
4. The head-corner swing past `z0` (<= 12 mm) vs the engine's support-head assumption.
5. The look still differs from the reference in fullness (section 9); more tuning or a pressure duvet may be needed before the owner accepts it.
6. Multi-threaded solver slowness (274 s case): pin `-t 1`.

## 12. Estimate to productionise

| Work | Size |
|---|---|
| Bake step: the 12 sims on 4.2.3 (`-t 1`), baked mesh files with metric UVs + sha manifest, re-run check | S-M |
| Generator integration: `gen_bedding.py` reads the baked mesh for duvet / bedspread instead of `cover_mesh` + `skirt_mesh`; receipts (measured side / foot / down, coverage margin, clearance, penetration, baked sha) | M |
| `drape-v1.json` version 4 from the baked manifest, drift check, params validation (drop the pinned reach / level hem / thickness) | S-M |
| Tests: pure tests on the baked meshes (gates, clearance on all 48 beds, watertight, UV continuity), fixtures regenerated, a Blender test of the export | M |
| One look-tuning round with the owner (fullness, turn-down) | S-M |
| 72 draped GLBs + receipts + renders on the server (folded models unchanged, regenerated only because receipts change) | S (machine time ~1-2 h) |

Total about 3-5 working days including one owner look round.

## 13. Owner decisions needed

1. Is the reference-match render's character acceptable as the direction (thin sheet, uneven drooping corners), or should we push for the fuller duvet
   shoulder / flare (a pressure duvet, more work)?
2. Bedspread foot corners rounded with r 0.30 (so the corner tips stay above the floor of the lowest bed) instead of square corners: acceptable?
3. Accept the contract changes of section 6 (measured `down` ~0.42 / ~0.44 instead of 0.30 / 0.38, thickness 0.020 / 0.012, no level hem, coverage gate,
   bake once on 4.2.3)?
4. A turn-down band at the head (the reference has one under the pillows): now or later?
