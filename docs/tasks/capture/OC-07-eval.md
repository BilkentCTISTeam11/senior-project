# OC-07 — Evaluation baseline (07a, 2026-11-13)

Spec: [OC-07-scan-repair-v2.md](OC-07-scan-repair-v2.md). Code state: the commit that adds this file. Data and contact
sheets: `capture-spike-data/_repair-eval/baseline-1/` (outside git).

    pnpm --filter @keyif/worker repair-eval <capture-spike-data> <out-dir> --arc 180,245,270 --sheets

## What was run

The six ABO reference models (CC BY 4.0), each turned into one fused surface of even triangles (the ground truth),
then cut down to what 39 to 57 cameras on an arc of 180°, 245° and 270° around the front see from 0.4, 1.0 and 1.7 m.
Two candidates are compared with the ground truth: the partial scan as it is, and today's repair of it (`v1`: the
production analysis, strategy selection, repair script and quality gate).

Coverage is the share of the ground truth's surface that has candidate surface within 1 cm, in percent, in total and
by where the ground-truth surface faces. "Open edges", "Loops" and "Branched" come from the production analysis.

## Result

| Product | Arc | Candidate | All | Front | Back | Left | Right | Top | Bottom | Excess m² | W × D × H | Open edges | Loops | Branched | Outcome |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| abo-bed | 180° | unrepaired | 55 | 99 | 13 | 89 | 89 | 100 | 3 | 0.00 | 1.00 × 0.99 × 1.00 | 723 | 7 | 0 | as-is |
| abo-bed | 180° | v1 | 55 | 99 | 13 | 89 | 89 | 100 | 3 | 0.00 | 1.00 × 0.99 × 1.00 | 719 | 6 | 0 | repaired: fill_holes: 2 new faces |
| abo-bed | 245° | unrepaired | 63 | 99 | 93 | 90 | 90 | 100 | 4 | 0.00 | 1.00 × 1.00 × 1.00 | 447 | 10 | 0 | as-is |
| abo-bed | 245° | v1 | 63 | 99 | 93 | 90 | 90 | 100 | 4 | 0.00 | 1.00 × 1.00 × 1.00 | 406 | 3 | 0 | repaired: fill_holes+cap_base: 27 new faces |
| abo-bed | 270° | unrepaired | 63 | 99 | 94 | 90 | 90 | 100 | 4 | 0.00 | 1.00 × 1.00 × 1.00 | 440 | 9 | 0 | as-is |
| abo-bed | 270° | v1 | 63 | 99 | 94 | 90 | 90 | 100 | 4 | 0.00 | 1.00 × 1.00 × 1.00 | 402 | 3 | 0 | repaired: fill_holes+cap_base: 26 new faces |
| abo-bookshelf | 180° | unrepaired | 75 | 88 | 35 | 98 | 98 | 93 | 41 | 0.00 | 1.00 × 1.00 × 1.00 | 1939 | 32 | 0 | as-is |
| abo-bookshelf | 180° | v1 | 75 | 88 | 35 | 98 | 98 | 93 | 41 | 0.00 | 1.00 × 1.00 × 1.00 | 1900 | 25 | 0 | repaired: fill_holes: 25 new faces |
| abo-bookshelf | 245° | unrepaired | 82 | 88 | 100 | 98 | 98 | 95 | 44 | 0.00 | 1.00 × 1.00 × 1.00 | 776 | 13 | 0 | as-is |
| abo-bookshelf | 245° | v1 | 82 | 88 | 100 | 98 | 98 | 95 | 44 | 0.00 | 1.00 × 1.00 × 1.00 | 768 | 11 | 0 | repaired: fill_holes: 4 new faces |
| abo-bookshelf | 270° | unrepaired | 82 | 88 | 100 | 98 | 98 | 95 | 44 | 0.00 | 1.00 × 1.00 × 1.00 | 749 | 8 | 0 | as-is |
| abo-bookshelf | 270° | v1 | – | – | – | – | – | – | – | – | – | – | – | – | no-strategy: MIRROR_UNCERTAIN |
| abo-nightstand | 180° | unrepaired | 73 | 95 | 15 | 97 | 97 | 99 | 40 | 0.00 | 1.00 × 1.00 × 1.00 | 590 | 4 | 0 | as-is |
| abo-nightstand | 180° | v1 | 73 | 95 | 15 | 97 | 97 | 99 | 40 | 0.00 | 1.00 × 1.00 × 1.00 | 584 | 4 | 0 | repaired: fill_holes: 6 new faces |
| abo-nightstand | 245° | unrepaired | 88 | 95 | 95 | 97 | 97 | 99 | 42 | 0.00 | 1.00 × 1.00 × 1.00 | 432 | 3 | 0 | as-is |
| abo-nightstand | 245° | v1 | – | – | – | – | – | – | – | – | – | – | – | – | no-strategy: MIRROR_UNCERTAIN |
| abo-nightstand | 270° | unrepaired | 88 | 95 | 95 | 97 | 97 | 99 | 42 | 0.00 | 1.00 × 1.00 × 1.00 | 430 | 4 | 0 | as-is |
| abo-nightstand | 270° | v1 | 88 | 95 | 95 | 97 | 97 | 99 | 42 | 0.00 | 1.00 × 1.00 × 1.00 | 424 | 4 | 0 | repaired: fill_holes: 6 new faces |
| abo-sofa | 180° | unrepaired | 58 | 100 | 6 | 99 | 98 | 95 | 4 | 0.00 | 1.00 × 0.99 × 1.00 | 586 | 8 | 0 | as-is |
| abo-sofa | 180° | v1 | 58 | 100 | 6 | 99 | 98 | 95 | 4 | 0.00 | 1.00 × 0.99 × 1.00 | 580 | 6 | 0 | repaired: fill_holes: 2 new faces |
| abo-sofa | 245° | unrepaired | 74 | 100 | 100 | 99 | 99 | 100 | 5 | 0.00 | 1.00 × 1.00 × 1.00 | 356 | 8 | 0 | as-is |
| abo-sofa | 245° | v1 | 74 | 100 | 100 | 99 | 99 | 100 | 5 | 0.00 | 1.00 × 1.00 × 1.00 | 344 | 5 | 0 | repaired: fill_holes: 6 new faces |
| abo-sofa | 270° | unrepaired | 75 | 100 | 100 | 99 | 99 | 100 | 5 | 0.00 | 1.00 × 1.00 × 1.00 | 364 | 8 | 0 | as-is |
| abo-sofa | 270° | v1 | 75 | 100 | 100 | 99 | 99 | 100 | 5 | 0.00 | 1.00 × 1.00 × 1.00 | 350 | 5 | 0 | repaired: fill_holes: 8 new faces |
| abo-table | 180° | unrepaired | 70 | 100 | 51 | 100 | 100 | 100 | 35 | 0.00 | 1.00 × 1.00 × 1.00 | 968 | 28 | 0 | as-is |
| abo-table | 180° | v1 | 70 | 100 | 51 | 100 | 100 | 100 | 35 | 0.00 | 1.00 × 1.00 × 1.00 | 932 | 19 | 0 | repaired: fill_holes: 18 new faces |
| abo-table | 245° | unrepaired | 74 | 100 | 100 | 100 | 100 | 100 | 39 | 0.00 | 1.00 × 1.00 × 1.00 | 502 | 10 | 0 | as-is |
| abo-table | 245° | v1 | 74 | 100 | 100 | 100 | 100 | 100 | 39 | 0.00 | 1.00 × 1.00 × 1.00 | 477 | 4 | 0 | repaired: mirror_z+fill_holes: 13 new faces |
| abo-table | 270° | unrepaired | 75 | 100 | 100 | 100 | 100 | 100 | 40 | 0.00 | 1.00 × 1.00 × 1.00 | 493 | 11 | 0 | as-is |
| abo-table | 270° | v1 | 75 | 100 | 100 | 100 | 100 | 100 | 40 | 0.00 | 1.00 × 1.00 × 1.00 | 469 | 6 | 0 | repaired: fill_holes: 14 new faces |
| abo-wardrobe | 180° | unrepaired | 55 | 100 | 2 | 100 | 100 | 4 | 4 | 0.00 | 1.00 × 0.99 × 1.00 | 408 | 1 | 0 | as-is |
| abo-wardrobe | 180° | v1 | – | – | – | – | – | – | – | – | – | – | – | – | no-strategy: MIRROR_UNCERTAIN |
| abo-wardrobe | 245° | unrepaired | 86 | 100 | 100 | 100 | 100 | 7 | 6 | 0.00 | 1.00 × 1.00 × 1.00 | 359 | 2 | 0 | as-is |
| abo-wardrobe | 245° | v1 | – | – | – | – | – | – | – | – | – | – | – | – | no-strategy: MIRROR_UNCERTAIN |
| abo-wardrobe | 270° | unrepaired | 86 | 100 | 100 | 100 | 100 | 7 | 6 | 0.00 | 1.00 × 1.00 × 1.00 | 352 | 2 | 0 | as-is |
| abo-wardrobe | 270° | v1 | – | – | – | – | – | – | – | – | – | – | – | – | no-strategy: MIRROR_UNCERTAIN |

## What it shows

1. **Today's repair changes nothing that matters.** In all 18 cases coverage after `v1` equals coverage before it,
   to the percent. Where it acts it closes holes under 5 cm (2 to 27 new faces). In 5 of 18 cases it finds nothing
   to do. No case was rejected by its quality gate.
2. **A half orbit loses the back and the bottom, as expected.** At 180° the back is covered 2 to 15 % on the
   wardrobe, the sofa, the bed and the nightstand, and the bottom 3 to 4 % on the first three. From 245° on the back
   is seen (93 to 100 %); what stays open is the bottom, and on the wardrobe the top (4 to 7 %: it is 1.91 m tall
   and the highest camera is at 1.7 m).
3. **The headline case is one loop.** The wardrobe at 180° is a front and two sides: the back, the top and the
   bottom are a single boundary loop of 408 edges. Closing "the back" alone is not possible on it; 07b-2's loop
   splitting is what this product needs, not 07b-1's single flat face.
4. **None of these partial scans is too shallow.** The sides are seen to the wall, so depth stays at 0.99 to 1.00 of
   the ground truth: all would pass today's size check. The population that fails it (a scan below about 74 % of
   the declared depth) needs a narrower arc or a real scan to appear here.
5. Open products are scored as they are: the bookshelf's and the table's "back" and "bottom" include the undersides
   and rear faces of shelves and tops, which no flat panel will ever cover. Their numbers are a ceiling to stay
   under, not a gap to close.

## The cut itself (exit criterion of 07a)

- After the tidy step no case has a branched boundary vertex or a non-manifold edge; none was refused for topology.
  Before it, 10 of 18 cases had 2 to 7 branched vertices; the tidy step needed 0 to 11 passes.
- Triangles: 32 868 to 38 692 in the skin (voxel 11 to 24 mm, chosen per model to stay under 40 000), 17 931 to
  32 750 kept.
- One component was dropped in two sofa cases (0.003 m²).
- Time on this Mac per case: cut 1 to 4 s, each analysis about 1 s, repair about 1 s, each measurement about 1 s.
  The production limits are 120 s (local) and 180 s (docker).

## What the harness does not model

- **What Apple's reconstruction leaves where it saw nothing.** Here it is a clean open edge. A real scan may carry a
  membrane across the gap or fused floor instead. This decides 07b-2 and 07c and is the next thing to find out.
- A surface counts as seen when one camera sees it; a real reconstruction needs it in several photos.
- Scanned texture, photogrammetry noise, reflective surfaces, floor and wall fragments.
- A wall: arcs of 245° and 270° put cameras behind the product, so they describe a free-standing product that was
  not walked around completely, not one against a wall.
- The pipeline's normalisation between scan and repair (the harness keeps every candidate in the ground truth's
  frame).

## First reconstructions of a half orbit (2026-11-13)

To see what Apple's reconstruction leaves where it saw nothing, two reference models were stood against a wall on a
floor in Blender (both speckled, so that camera positions can be found), photographed 75 times on a 180° arc at 0.4,
1.0 and 1.7 m, and reconstructed on this Mac with `PhotogrammetrySession` at `.reduced` detail, the detail the phone
uses. Files, scripts and view sheets: `capture-spike-data/_repair-eval/recon-1/` (outside git). No cost.

| | Wardrobe (1.29 × 0.51 × 1.91 m) | Sofa (1.879 × 0.921 × 0.77 m) |
| --- | --- | --- |
| Triangles, components | 21 969, one | 14 838, one |
| Size after scaling to the declared height / width | 1.28 × 0.52 × 1.91 m | 1.879 × 0.97 × 0.77 m |
| Boundary edges, loops | 51, two | 20, two |
| Largest loop | 37 edges, 6.3 m round, 2.3 m² (the back face is 2.46 m²), 26 cm out of plane | 13 edges, 4.0 m round, 0.73 m² (the back face is 1.45 m²), 15 cm out of plane |
| Branched vertices, non-manifold edges | 0, 0 | 0, 0 |
| Today's analysis | `simple: false` for both loops; no operation | the same |

Looked at (sheets `wardrobe/sheet2.jpg`, `sofa/sheet2.jpg`):

- **The front and the sides are good**, with their texture, on both.
- **The unseen back is an open edge, not a membrane**: one loop of a few long edges roughly along the rim of the back.
  The loop-based approach of 07b fits, and its topology guards do not refuse these scans.
- **The loop is not flat** (15 and 26 cm out of plane). Today's `simple` test fails for that reason alone, as the
  architect review predicted; 07b-1's test on the projected ring is needed.
- **Top and bottom are not open.** The wardrobe's unseen top is closed by a bow-tie of surface in the wall's colour,
  its bottom by an arc in the floor's colour; the sofa's underside between the legs is closed by a sheet in the
  floor's shadow colour. These are wrong surfaces, but they are closed: `cap_bottom` and `cap_top` have nothing to
  cap on them, and 07c (removing fused surroundings) is what improves them.
- **Triangles are uneven**: long edges on flat areas and along the boundary, unlike the harness's even skin.
- The sofa is 5.5 % deeper than declared: its back edge flares outwards. An alignment rule that refuses anything
  above 1.05 × declared would refuse it.

Limits: the photos are renders, not a phone's; no LiDAR depth, so the scale is arbitrary (the phone's is metric); the
app's own bounding box and masking are not applied; two products, one run each. What it settles is the question the
harness could not: on this evidence Apple leaves an open back and closes top and bottom with fused surroundings.

Consequences for the plan:

1. 07b-1 as specified (align, close the open back at the declared plane) applies to both scans and can be built now,
   with the alignment limit raised from 1.05 to 1.10 × declared.
2. 07b-2's loop splitting matters less than the harness suggested: the reconstruction itself separates the back from
   top and bottom. It stays for the case where it does not.
3. 07c is next after 07b-1, and can start from these two scans.
4. The same route works for the owner's shots: a slow video or 30 or more photos of a product from the front half,
   reconstructed on this Mac.

## v2: alignment and the back panel (07b-1 core, 2026-11-13)

Run `v2-2` (`capture-spike-data/_repair-eval/v2-2/`, same command, now with a `v2` row per case) and
`repair-eval scan` on the two reconstructions (`recon-1/<product>/v2/`). Code state: the commit that adds this
section, which includes the fixes of an independent code review (one blocker, four major findings; see the spec).
The numbers of the first version, before that review, are not kept: its alignment was biased and its cut test was
blind on fine meshes.

"Back gap" is the mean distance from the ground truth's back-facing surface to the candidate, in centimetres: a
panel a little off its plane covers nothing at a tolerance of 1 cm but is close.

### The harness's partial scans at 180°

| Product | Coverage, all | Back | Back gap cm | Top | Bottom | Open edges | Excess m² | What v2 did |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Wardrobe | 55 → 100 | 2 → 100 | 30.3 → 0.7 | 4 → 100 | 4 → 100 | 408 → 0 | 0.00 | back panel; the sweep closed top and bottom |
| Nightstand | 73 → 80 | 15 → 17 | 6.8 → 1.7 | 99 | 40 → 80 | 590 → 248 | 0.37 | back panel; the sweep closed the bottom |
| Sofa | 58 → 58 | 6 → 6 | 14.5 | 95 | 4 → 4 | 586 → 580 | 0.00 | panel refused: its sweep would pass through retained surface |
| Bed | 55 → 55 | 13 → 13 | 5.5 | 100 | 3 → 3 | 723 → 719 | 0.00 | small holes only; openings reported and left |
| Bookshelf | 75 → 75 | 35 → 35 | 1.6 → 1.5 | 93 | 41 → 41 | 1939 → 1900 | 0.00 | small holes only; openings reported and left |
| Table | 70 → 70 | 51 → 51 | 1.4 | 100 | 35 → 35 | 968 → 932 | 0.00 | small holes only; openings reported and left |

- **The wardrobe is complete**: every face covered, no open edge, nothing added away from the ground truth. Its
  back, top and bottom were one loop; sweeping that loop straight back to the panel closed all three.
- **Nightstand: bottom closed, back panel in place but not counted.** The panel stands on the declared back plane;
  the product's own back is set in. At 1 cm tolerance it is not "covered" (17 %), and the panel is the excess
  (0.37 m², the size of the back face); the mean distance to the back fell from 6.8 to 1.7 cm.
- **Sofa: refused.** The loop runs from the back down over the whole underside (up to 89 cm in front of the panel).
  Swept straight back it passes through retained surface by more than a centimetre, and the cut test refuses it.
  Before the code review the cut test did not see this on a fine mesh, and the sofa counted as closed (bottom 92 %).
  Whether the refusal is too strict for a sofa (legs through a bottom panel look right) is left for a real scan; on
  the reconstructed sofa below the sweep is short and the panel is accepted.
- **Bed, bookshelf, table: nothing closed.** Their large openings did not qualify as a missing back and are listed
  as `OPEN_FACE_UNSUPPORTED`. Why each one fails (direction, outline, size) has not been looked at; for the open
  products (bookshelf, table) a flat back would be wrong anyway.
- At 245° and 270° the back is seen and v2 does what v1 does (small holes, a flat base). The wardrobe's top and
  bottom are then open on their own and are left: that is 07b-2.
- No case was rejected by the v2 gate, and in no case is coverage lower than before the repair. Every aligned case
  is within 0.05° of the ground truth's orientation, measured where the model stands.

### The two reconstructions

| | Wardrobe | Sofa |
| --- | --- | --- |
| Turn found | −90.4°, fit 0.975 | −88.5°, fit 0.979 |
| Opening | 37 points, 2.31 m², up to 32 cm in front of the panel | 13 points, 0.73 m², up to 28 cm |
| Repair | back panel, 105 new faces, colour from the texture | back panel, 39 new faces, colour from the texture |
| Open edges | 51 → 14 | 20 → 7 |
| Size after | 1.28 × 0.52 × 1.91 m (declared 1.29 × 0.51 × 1.91) | 1.88 × 0.94 × 0.77 m (declared 1.879 × 0.921 × 0.77) |
| Gate | passed | passed |
| Time | about 3 s | about 3 s |

The wardrobe's turn does not move when a wrong size is declared (1.3287 × 0.561: still −90.4°; the first version
turned it to −88.2° to make the width match).

Looked at (`before-after.jpg`, from the first version; the models differ by two faces): both models now face the
front and are closed behind. The sofa's panel is dark like the sofa; its sweep is faceted, because the ring has only
13 points. The wardrobe's panel is light grey: its ring runs along the wall- and floor-coloured surface fused to the
top and bottom, and the colour is averaged along the ring. The crumpled wall-coloured top and a small hole next to
it remain. Both are 07c's subject.

There is no ground truth in the scan's own frame for these two, so they have no coverage numbers.

### Not done yet

- Nothing of this runs in the worker: stored versions, the database helpers, the size check and owner decision D1
  are the wiring part of 07b-1 (designed in the spec).
- A scan of a real product.

## First real footage: a mirrored wardrobe in a showroom (2026-11-13)

The owner's first shots: a six-door wardrobe (four bronze-mirror doors, two white gloss doors) in a furniture
showroom under track lights, with a bed standing in front of it. Two phone videos sweeping across the front (10 and
13 s; 576 × 1024 after a messenger's compression) gave 68 frames, reconstructed on the Mac with
`PhotogrammetrySession` at `.reduced` detail. Files: `capture-spike-data/owner/gardirop-aynali/scan/` (outside git).

Result: one component of 17 228 triangles, 106 boundary edges, proportions 2.93 wide × 1.17 high × 1.51 deep (a
wardrobe is about 0.6 deep). Looked at (`look/sheet2.jpg`): the wardrobe's front is a flat plate with the **reflected
showroom baked into it as a picture**; large sheets in the colours of the bed and the floor spread out in front of it
and behind it. It is not a model of the product and no repair makes it one.

What this settles and what it does not:

- It is the first real evidence for the route rule in OC-00: a product whose main surface is a mirror does not go to
  the scan route. The photo route is the one to try on it (the same shots, with the declared size).
- The input was poor for photogrammetry apart from the mirrors: low resolution, strong compression, two short
  sweeps, a bed in the way. A good capture of this product would still meet the mirrors; how much better it would be
  is not known.
- This was not the phone's guided capture session, which masks the object and uses depth.

## Case 2026-11-15: a hallway chair, back closed by a draped sheet

The owner scanned a real upholstered dining chair with the phone app (guided `ObjectCaptureSession`, on-device
`PhotogrammetrySession`) in a narrow hallway: front and sides only, never behind. The app allows finishing after 20
shots; whether this capture completed a scan pass is not recorded anywhere. Uploaded file: `mwi5umw9-706e830c4aba.usdz` (7.3 MB; one mesh, 25 000
triangles, a 2048² colour, normal and AO texture; `metersPerUnit` 1, up Y). Worker log: `asset rejected
{issues:["SCALE_MISMATCH"]}`, then `size check: not a partial scan; rejection stands {strategy:"none", uncertain:true}`.
The listing (0.70 × 0.80 × 0.85 m, W × D × H) was wrong; that part is the vendor's. This section is about the other
part: with a correct listing this scan would have gone to admin review as it is, with nothing flagged.

Files (outside git): `~/.claude/jobs/68d19766/tmp/owner-scan/` (the USDZ; `glb/chair.glb`, the worker's own USDZ
import script plus `normalizeGlb`'s translation; `analysis/listing*.json` and `analysis/measured*.json`, the
production `analyse.py` in v2 mode with each declared size; `measure/chair.json`; `renders/`). Scripts:
`~/.claude/jobs/68d19766/tmp/owner-scan-tools/`. Nothing ran in the worker, no database, no paid call.

### What the file is

| Measure | Value |
| --- | --- |
| Size (W × D × H) | 0.466 × 0.541 × 0.987 m (Apple's file is already centred and on the floor) |
| Triangles, components | 25 000, one |
| Welded topology | **0 boundary edges**, 0 non-manifold edges, Euler characteristic 0 (genus 1): a closed surface |
| Boundary loops seen by `analyse.py` | none |
| Seat top, backrest | seat at y ≈ 0.48 m; backrest from z = −0.27 to −0.16 m (front is +Z) |
| Triangle size by facing (mean area) | front 0.25 cm², right 0.16, top 0.32, left 0.58, **back 1.22**, **bottom 2.02** |
| Triangles per m² by facing | front 40 500, right 63 800, top 31 300, left 17 300, **back 8 200**, **bottom 4 900** |
| Share of surface / of triangles | back 25 % of the area on 8 % of the triangles; bottom 16 % on 3 % |
| Slivers (longest edge > 8 × its altitude) | back 4.9 %, bottom 3.4 %, left 7.1 %; front and right 1.3 % |
| Lowest point per quadrant | front-left 0.000, front-right 0.001, **rear-left 0.015**, **rear-right 0.180 m** |
| Cross-section 5–8 cm above the floor | front legs 2.2 × 0.6 and 2.0 × 2.5 cm; rear left **0.2 × 0.6 cm** (a drip, 5 vertices); rear right nothing |
| Texture local contrast (mean abs. difference to pixels 3 px away) | right 0.017, top 0.016, front 0.010, **back 0.006** (lowest) |
| Mean colour (RGB 0–1) | front 0.49/0.41/0.34, back 0.52/0.46/0.40, the sheet under the seat at the rear 0.50/0.44/0.37 |

Looked at (renders, Workbench, glTF +Z = front):

- `renders/probe-tex-front.png`: the front, the seat and both front legs are right, with texture.
- `renders/probe-tex-left.png`: from the side, the rear legs are thin drips; one ends in mid-air.
- `renders/probe-tex-back.png`: the back of the backrest is one smooth sheet with a crease; under it the surface
  hangs down in points instead of two legs.
- `renders/probe-solid-rear34.png`: without texture, a triangular sheet runs from the backrest's lower edge diagonally
  down to a needle near the floor.
- `renders/probe-solid-below_rear.png`: from low behind, the backrest's sheet runs into the seat's underside. The
  "rear legs" are two hanging spikes and a thin sheet.
- `renders/probe-tex-right.png`, `probe-tex-top.png`, and every view untextured (`probe-solid-*.png`).

So the reconstruction **closed what it never saw**. There is no hole. The back is a coarse, smooth, chair-coloured sheet,
and the rear legs are missing apart from drips. The sheet has the chair's colour, not the floor's or the wall's, so it
is not fused surroundings: 07c's clean stage would not remove it.

**This contradicts the recon-1 conclusion above** ("on this evidence Apple leaves an open back"), which consequence 1
and 07b-1 rest on. recon-1 was a Mac reconstruction of rendered photos without the phone's session, masking or depth.
This scan, the phone's own output for a real product shot from the front half, is watertight; whether that is the
rule is not known (one scan).

### Why the worker said "not a partial scan" (and what `uncertain` means)

1. `validateGlb` (`apps/worker/src/glb.ts:712-730`): the best of the two yaws is the direct one. Its largest ratio is
   width 0.70 / 0.466 = 1.50 (depth 1.48, height 1.16), above 1.35, so the only issue is `SCALE_MISMATCH`.
   `pipeline.ts:137-149` stores the rejection and calls `partialScanChild`.
2. `partialScanChild` (`pipeline.ts:335-383`): the gate at :338-339 passes (v2, Blender on, vendor scan, one
   `SCALE_MISMATCH`). The unit-error test at :345-346 passes: 0.54 < 1.35 × hypot(0.70, 0.80) = 1.44, and
   0.99 < 1.35 × 0.85 = 1.15. Then `analyseScanV2` runs (:351).
3. In `analyse.py`, **the decisive fact is that there is no loop at all**. `oriented_rings` → `boundary_loops` yields
   nothing on a closed mesh, so `opening_of` (:285-295) returns None, and `alignment.opening` is false (:305, :317).
   Without an opening, `open_back` can never find a back, and `cap_back` can never be selected
   (`heuristic.ts:88-90`).
4. `uncertain: true` is the alignment's verdict, and here it is secondary. The footprint's hull rectangle is
   0.537 × 0.467 at about 89°, and only the quarter turns that fit 1.10 × declared are kept (:348). The best one
   costs |0.537/0.70 − 1| = 0.233 for width, plus 1 − 0.467/0.80 = 0.416 for depth. A short depth is charged
   because there is no opening (:352). The total is 0.649, above `ALIGN_MAX_COST` 0.30, and the runner-up is only
   0.0125 behind (less than 0.03), so `uncertain` (:369). `analyse_v2` then returns early (:470-471).
   `ALIGNMENT_UNCERTAIN` is recorded only when there is an opening (`heuristic.ts:89`), so this scan's report has
   no skip reason at all: `strategy none`, `skipReasons []`, `unsupported []`.
5. `pipeline.ts:354-359` needs a certain alignment **and** `cap_back`. Both fail, so the result is the log line at
   :361, and the `SCALE_MISMATCH` rejection stands. That outcome is correct for this listing.

**With a listing of 0.47 × 0.54 × 0.99 m** the path is a different one. `validateGlb` passes (ratios ≤ 1.01), so
`partialScanChild` never runs. `scanCheckpoint` (`pipeline.ts:159`, :272-303) runs analyse v2. Measured with that
declared size: aligned, yaw −1.0°, fit 0.988, no opening, `openBack` null, no operation, strategy `none`, no skip
reason, no unsupported opening. `enqueueScanChild` returns at :306 (strategy `none`): no repair child. The asset
goes to `ADMIN_REVIEW` as uploaded (:162-179). The admin sees the six before-renders (one of them is the back) and,
when the judge runs, its note. Nothing in code marks the back as invented. The judge prompt
(`apps/api/src/capture-ai/judge-prompt.ts:35`) tells the judge: "A flat back or a flat underside in one plain colour is
therefore expected and is not a flaw … It is a flaw only when such a side is still open". So the one check that looks
at the renders is told to excuse exactly this.

**v2 is blind to this class by construction.** Every v2 rule (alignment's front, `open_back`, D1's partial test, the
`OPEN_FACE_UNSUPPORTED` list) starts from a boundary loop. A scan that the reconstruction closed has none. This is
not a threshold that is slightly off.

### What the server knows about the shooting directions

Nothing today:

- The model upload sends only the file (`apps/mobile/src/objectCapture/upload.ts:108-109`).
- The evidence upload sends `assetId` and up to 10 (12 with close-ups) JPEGs (`evidenceUpload.ts:40-43`). They are
  re-encoded without metadata (`ObjectCaptureEvidence.swift:64-65`) and carry no pose.
- The USDZ has no cameras or poses. Its layer data holds only the reconstruction config and the creator.
- The raw shots are deleted after the reconstruction (`ObjectReconstruction.swift:111`).

The phone does know something:

- `ObjectCaptureSession.userCompletedScanPass` and `numberOfShotsTaken` are already read in
  `ObjectCaptureModel.swift:153-157`. Finishing is allowed after the minimum shot count without a completed pass
  (:172-175, "finishAnytime").
- The reconstruction could also be asked for the camera poses. Whether `PhotogrammetrySession`'s poses request is
  available at the app's minimum iOS has not been checked.

### What would catch it, and options

What has to be detected: **a side the cameras never saw, closed by the reconstruction with an invented surface**
rather than left open. Repairing it blindly is ruled out (rule 19: the true back and rear legs are unknown). The
target is that such a scan is never shown or approved as if it were complete: a visible flag, and advice to the
vendor.

**(a) The phone says what it saw.** At finish, keep `userCompletedScanPass`, `numberOfShotsTaken` and, if
available, the reconstruction's camera poses (a few kB). Send them with the model upload. The server stores them on
the asset. With poses, the faces whose normal points away from every camera are a lower bound of the invented area
(occluded faces that face a camera are unseen too); they can be measured, rendered in a colour for the admin, or cut
away. Without poses, "pass not completed" is a cheap signal that unseen sides may exist. Whether a front-and-sides arc
can ever complete a pass is not known; if it can, only poses would catch this scan.
- Cost: mobile native and JS, an upload field, an API and schema column, worker use. About one task of the size of
  06c.
- Risk: low. It is evidence, not inference. Old app versions send nothing, so the server must treat "missing" as
  "unknown", never as "complete".

**(b) A file-only review flag for closed meshes, never a repair.** In `analyse_v2`, when the mesh has no large
opening, compare each horizontal facing with its opposite (front/back, left/right in the footprint's frame) by
triangle size and texture contrast, and look at the floor contacts. Without an opening the alignment cannot tell
front from back (a half turn counts as the same answer, `analyse.py:363`), and a scan is stored as the phone held it.
So the rule must not assume which side is the front. Flag (a skip-reason style code, e.g. `UNSEEN_SIDE_CLOSED`, with
the facing) the side that is much coarser and flatter than its opposite. For legged products, also flag a corner of
the footprint without floor contact.
For this chair: back 1.22 vs front 0.25 cm² (4.9×), with the lowest texture contrast; one rear corner 18 cm off the
floor and the other a 3 mm drip.
**The same file shows the weakness.** The left side, which was seen, is 3.7× coarser than the right (0.58 vs
0.16 cm²). On this one scan a density threshold would have to sit between 3.7 and 4.9: too narrow to call. The
underside (8× coarser) is no evidence either way, since every scan's underside is unseen. Texture contrast and floor
contacts are the more usable parts.
- Cost: about 50 lines of Python in `analyse.py`, a contract field, tests. Blender time is about the same as today.
- Risk: medium to high. It is n = 1 and uncalibrated. Apple's adaptive meshing also gives large triangles on any
  genuinely flat surface (a wardrobe's side, a table top), and the legs test only fits furniture with legs. It has to
  be calibrated on this scan, the two recon-1 scans and complete real scans before it is trusted (rule 18). As a flag
  that only sends a scan to a closer look, a false positive costs an admin a glance.

**(c) The judge.** Change `judge-prompt.ts:35`: a plain back is acceptable only when the repair put it there (the
"after" set), not when the scan arrives closed. Add a flaw such as "invented side".
- Cost: a prompt and schema version bump, paid calls as today.
- Risk: it does not gate. It runs only with consented evidence and the judge enabled, and a model's reading of a
  smooth back is itself uncertain.

**Recommendation:** (a) as the durable fix. It turns "what was seen" from a guess into data the phone already has.
Add (b) as the stop-gap that keeps such a scan from shipping silently until (a) is live and old app versions are
gone. (b) only flags; it never repairs.

**Caveat on (b), rule 19.** A code in `analysis.skipReasons` is not visible today. The API passes `skipReasons`
through (`apps/api/src/assets/vendor-assets.controller.ts:68`), but no web component outside tests renders them; the
admin review page shows renders, evidence photos and the judge's note. So (b) needs one display line in the admin
review (and, for the vendor, an advice text such as "the back was not shot; it is invented in the model"). Without
that line, (b) is still silent. That UI line and any change to `pipeline.ts` (e.g. holding such a scan in review with
the flag rather than as an ordinary `ADMIN_REVIEW`) are product changes, not made in this pass.

(c) is worth doing when the judge prompt is next revised, whatever is chosen, because today its sentence excuses this
case.

### Not determined

- Whether the phone's guided capture *always* closes unseen sides, or only with this product and light. This is one
  scan. recon-1's open backs came from a different setup.
- The detail level: the USD layer says `detail level: .mobile`, while `ObjectReconstruction.swift:78` requests
  `.reduced`. Why they differ was not looked into.
- The thresholds for (b): not calibrated. No complete real scan was measured for comparison.
- Whether this capture had `userCompletedScanPass` true (the app does not record it), and whether a front-and-sides
  arc can ever set it. The owner may remember whether the app showed its "pass complete" hint.
- Whether `PhotogrammetrySession` can return per-shot poses on the app's minimum iOS, and their size.
- The floor's colour in the hallway (no evidence frames were looked at), so "not fused surroundings" rests on the
  sheet having the chair's colour.
- What the judge actually said about this asset, if it ran (no database access in this pass).
