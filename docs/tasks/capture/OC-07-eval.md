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
