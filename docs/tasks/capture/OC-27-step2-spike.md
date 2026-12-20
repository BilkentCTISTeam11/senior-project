# OC-27 step 2: the no-AI spike (spec §5.1)

Status: done 2026-12-20. Spec: `OC-27-upholstered-fidelity-spec.md` rev 2 (branch `feature/oc27-step1`), §1, §2.1, §5,
§8. No AI calls, no network calls to AI providers, no live system, no production code changed. Input: the armchair pack
of run 4a58fb15 (photos 00–10, builds b1–b5). Declared size 770 × 700 × 780 mm: the pack's `summary.json` has no
`validation.declared`, but b5's bounds and its SIZE_MEASURED deltas (0, −1.9, −0.3) reproduce it.

Artefacts (outside git): `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/spike2/`
(`build/spike.py` the construction, `runs/` builds, GLBs, job outputs and `probes.jsonl`, `tools/` the probe and check
scripts, `renders/` Blender views and clay sheets, `checks.txt`, `runs/subsurf/`).

## 1. Results

| Question | Answer |
|---|---|
| Does a hand-written target construction pass the API's checks? | Yes. `glbFacts` reads it, `geometryCheck` passes: 771.8 × 699.8 × 780.0 mm (deltas +1.8, −0.2, 0), centred, on the floor, 18,204 triangles, 11 parts, 3 materials, 398 KB, every part watertight under forma's strict check. Run through the worker's real job (`handleSculptJob`, docker sandbox, pinned forma). |
| How much does `subsurf` shrink it against the size gate? | Whole model: 0.6–0.7 mm (≤ 0.09 %) at level 1–2, against tolerances of 15.4 / 14.0 / 15.6 mm. That holds only because parts without `subsurf` set the extremes. A lone subsurfed sweep lost 9.4–10.4 mm of its 706 mm depth (against the 14 mm tolerance) and moved its centre 3.6 mm (against 5 mm). The risks are per part: ends recede 9–16 mm (joint tolerance is 5 mm), level 2 gives 106–113k triangles (budget 50k), and `subsurf` on a booleaned shell fails strict. |
| Do A2's probes and A3's widths tell the spike from b5? | Per relation. **Contact** (`mounted_on` without `covers`) separates them. **`continues_into`** separates them, but only in the revised form, and that form was arrived at after a first run that passed b5 (§5). **`flush_with` side** separates them at z 300 only. **`flush_with` front** does not separate them (b5 passes, as §5.5 predicted). **`covers`** fails the real chair too: photo 00 shows 42–100 mm of fabric arm front beside each post. **A3** is not shown: the spike's silhouette was built from the same corrected photo it is scored against. b5 is ≥ 6.4 % off under all three camera fits, and the raw 4 % gate fails every build. |
| Clay preview time | +0.86 s per build (b5) and +1.55–1.72 s (spike) for three clay views in the docker sandbox, against the 150 s job budget. Edge lines survive on the light colour. |

## 2. The spike build

Construction (`build/spike.py`, a Python program that prints forma, as a DETAILED build does):

- `shell`: U-shaped upholstered wall. The outer loft has straight arms and a semicircular back, and narrows downwards. The cavity is the outer outline offset inwards by the wall thickness (95 → 105 mm), so there is no ledge. A rim cutter removes everything above the traced rim seam, and two notches take the posts.
- `roll`: a soft D section (105 mm wide at the seam, 95 mm high, a 10 mm outward bulge, superelliptic top) swept along the wall's top centreline. It rises from 615 mm at the arm fronts to 780 mm at the back (the agent's own `rim_top` trace), and its sides go 15 mm into the wall.
- `seat`: a cushion loft between the walls, with a rounded front and top edge. Its front is flush with the posts.
- `front_post_left/right`: one wooden piece from the floor to the arm top, in a notch at the arm's outer front corner. The front face is flush with the arm front and the outer face is flush with the shell side and roll. The post bends in from the arm top to about z 300, then the leg splays out (§4).
- `back_leg_left/right`: under the back of the shell, splayed out and back, touching its underside.

Renders: Blender six views `renders/spike/sheet.jpg`. Clay previews, b5 above and spike below: `renders/clay-b5-vs-spike.jpg`.

What forma 0.4.6 did on the way (each is something the agent would hit too):

1. **`loft` resamples every section.** Every section becomes `segs` points (default 24, max 128) spaced evenly along its perimeter, whatever its point count (`resample_closed_2d`, `primitives.rs:757`). The language doc's "equal-size profiles connect their original corners directly" is wrong for 0.4.6, and the agent's text does not mention `segs`. Effects: a 51-point U outline lost 3.6 mm at the back apex, and the corners survive only where a sample happens to land. In b1–b5 the left and right arm fronts differ for this reason: the post's embedding is 21–51 mm on the left and 58–62 mm on the right. Fix used: `segs=128`, sections written as 128 evenly spaced points, and front corners rounded (r 20).
2. **`sweep` has no up vector.** On a path that rises while it turns, the rotation-minimising frame rolls the section: 13.7° at the back here. That opened a 21 mm wedge between the roll and the shell (outer edge lifted, inner edge sunk). A linear `twist` cannot undo it, because the roll goes 0 → 13.7° → 0. Fix used: five sweeps (straight rising arms, rising arcs with a compensating twist, level back) as separate parts.
3. **`add()` of the sweep pieces fails strict.** It failed always with glued caps, and with overlaps it depended on the overlap length (5 and 12 mm passed, 8 mm failed). So the roll is five parts. The worker's same-material union then tries to join them with the shell (2.3 s), fails strict, keeps them separate, and tells the agent "join them with add() in your script". That advice cannot work here.
4. **Strict is fragile for carved rims.** The y-sliced rim cutter passed in 14 of 20 level offsets with 24-segment lofts and 5 of 12 with 128-segment lofts. Moving the post notch's back face by 2 mm changed pass/fail.
5. **The y-sliced rim cut and a radial roll disagree across the wall at the rising back corners.** That gave a 41 mm slit on the inner side at 30° and 150°, visible as a dark arc in Blender. Sinking the roll's sides 15 mm into the wall hides it (`noembed` control, §5).
6. **Coplanar faces of two parts render as a black slot in Blender.** The roll's embedded front end and the shell's front face shared a plane. Starting the roll 0.5 mm behind the front fixed it.

## 3. `subsurf` against the size gate

| Build, parts with `subsurf` | Strict | Whole-model size change | Worst part change | Triangles |
|---|---|---|---|---|
| spike, roll pieces + seat, level 1 | pass | −0.6 / −0.3 / 0.0 mm (≤ 0.08 %) | roll piece ends −13.4 mm (3.5 %) | 37,298 |
| spike, roll pieces + seat, level 2 | pass | −0.7 / −0.4 / 0.0 mm (≤ 0.09 %) | roll piece ends −15.8 mm; seat volume −11 % | 112,802 (over 50k) |
| spike, booleaned shell as well, level 1–2, crease on or off | **fail** (self-intersection) | — | — | — |
| b5, coarse shell + seat, level 1 | pass | −0.3 / −0.2 mm | seat −7.1 mm deep, volume −35 % | 10,976 |
| b5, coarse shell + seat, level 2 | pass | −0.5 / −0.5 mm | seat −20 mm wide, −26 mm deep, front recedes 7.5 mm from the posts | 42,440 |
| b5 / spike, `crease=true` on booleaned shells | **fail** | — | — | — |
| single open sweep with a sloped end, level 2 | pass | front end recedes 8.8 mm (1.3 %) | — | 16× |

The bounding box hardly moves here, because the extremes lie on flat faces, dense curves, or parts without `subsurf`. When
a subsurfed part sets an extreme, the shrink reaches the gate: the lone sweep lost 9.4–10.4 mm of its 706 mm depth
(tolerance 14 mm) and moved its centre 3.6 mm (tolerance 5 mm). What moves in every case are the joints: the
ends and edges where parts meet recede by more than the 5 mm joint tolerance and open NEAR_GAP and GRAZING_GAP
findings. Other effects: the triangle budget breaks at level 2, and strict pass/fail on a booleaned shell flips with mesh
density (it passed with 24-segment lofts and failed with 128).

## 4. The photo silhouette needs perspective (corrects spec §2.1)

Photo 00 is not a front elevation. Three pinhole cameras were fitted to the rows of three known heights on the front plane
(floor at row 1458, shell bottom 250 mm at 1260, post top about 600 mm at 955) and to the post-top span. All three put the
camera 33–37° pitched down, 1.3–1.75 m high and 1.15–1.75 m away. Between z 0 and z 600, the same real width appears
14–20 % narrower at the floor. The analyst's numbers in §2.1 do not survive this correction:

- In pixels, the front silhouette goes 1.00 (post top) → 0.80 (shell bottom) → 0.80 (floor). That is the "bottom:top 0.82" and the "bends inward ~60 mm, then runs straight" of §2.1.
- Corrected (mean of the three fits): 1.00 → 0.98 (z 550) → 0.95 (467) → 0.92 (378) → 0.91 (284) → 0.91 (209) → 0.93 (104) → 0.97 (6). So the posts bend in about 34–44 mm from the arm top to about z 300, and the legs splay out towards the floor. Legs that look vertical in a downward-pitched photo lean outwards. All three fits show the splay, at 5–7.5 % (about 15–28 mm). They disagree by up to 7 % at the floor (0.934 against 1.0), so the size of the splay is an estimate.
- The analyst's 0.82 is the uncorrected pixel ratio. The corrected ratio at the shell bottom is 0.89–0.93 across the fits, which is nearer the agent's 770 → 724 (0.94). The camera fits are too loose to say more. "Leans the wrong way" still holds: b5's leg leans in (372 → 350 mm) where the real leg splays out.
- Photo 00 also shows how the arm front is built (colour rows across the left post). Below the seat top, the fabric seat rail runs from post to post. Above it, a fabric arm front lies inboard of each post, about 42 mm wide at z ≈ 375, 61 mm at 423, 88 mm at 467 and about 100 mm at 510. The arm thickens towards the roll, and photo 08 shows the arm end wider than the post top. The spike has a roughly constant 60 mm strip instead (a limit, §8).

The spike uses the corrected silhouette. The side widths could not be annotated: every side photo is a 3/4 view.

## 5. Probes (A2) and widths (A3)

The joint plan (parts, faces, probe heights, seam from the trace, tolerances = the spec's start values) was written from
§2.1 and photos 00/01/08/10 before any build was probed, and the relations and tolerances were not changed afterwards.
The probe implementation and the spike were changed after the first run, so the separation below is **not a blind
test**. On that run the spike failed `continues_into` (5.3–6.6 mm at the back, a real step in the spike) and b5 passed it
(1.6 mm). The changes after that run:

1. A bug fix in the seat probe.
2. The `continues_into` window changed from ±30 mm around the plan seam to the window below. That is what made b5 fail.
3. Three radial corner probes were added after a Blender render showed a slit the probes had missed.
4. Spike repairs: loft `segs`, the sunk roll, the 0.5 mm front setback.

The ledge, circular-tube and `noembed` controls were built after those changes, to test them. The relations:

- `mounted_on(post, arm, −y)` with `covers`, probes at z 300/400/500/560. The check is contact along the face normal at the post's centre; overlap is reported as embedding.
- `flush_with(post, arm, −y)` and `flush_with(post, arm, ±x)`. The arm is read on a parallel line 15 mm beside the post, not on the same ray.
- `flush_with(seat, post, −y)`.
- `continues_into(roll, shell)` along the seam (the traced rim less the 100 mm roll). It is read on the union of both parts, so a one-part build is still checked, and reports surface steps between samples 2.5 mm apart and the widths each side.
- `mounted_on(back leg, shell, −z)`.
- A3: front-zone widths (parts within 100 mm of the front) at 8 heights, scale-free, against the photo ratios.

Readers: `glbPartMeshes`, `hitsAlong`, `sliceExtent` (production code, imported unchanged). The probes ran on b1 before
its union (regenerated), b2–b5, b5 with its roll split off, the spike, and eight controls (perturbations of the spike).
Values in the table are mm, right post; the left post agrees except for the embedding depth (item 1 of §2).

| Build | mounted (contact) | covers | flush front | flush side z300/400/500 | seat front | continues_into worst step | back leg | G2a front: fits A/B/C; raw photo |
|---|---|---|---|---|---|---|---|---|
| b1 | FAIL, embedded 58–61 | FAIL 96–99 | pass ≤ 4.3 | FAIL 17.3/8.7/2.5 | pass −2.7 | pass 0.4 (no roll part) | FAIL, embedded 30 | 8.0/9.8/8.7 %; 20.9 % |
| b2 | FAIL 58–61 | FAIL | pass ≤ 4.3 | FAIL 17.3/8.7/2.5 | pass −4.7 | pass 0.4 (no roll part) | FAIL 30 | 8.0/9.8/8.7 %; 20.9 % |
| b3 | FAIL 58–65 | FAIL | pass ≤ 4.3 | FAIL 17.3/8.7/2.5 | pass −4.7 | **FAIL 18.9** (inner ledge) | FAIL 30 | 8.0/9.8/8.7 %; 20.9 % |
| b4 | FAIL 58–61 | FAIL | pass ≤ 4.3 | FAIL 17.3/8.7/2.5 | pass −4.7 | **FAIL 18.9** | FAIL 30 | 8.0/9.8/8.7 %; 20.9 % |
| b5 | FAIL 58–62 | FAIL 96 | **pass 0.5–4.3** | FAIL 12.2/5.4/1.0 | pass −4.7 | **FAIL 18.9** (ledge 8–19 at all 9 probes) | FAIL 30 | 6.4/8.1/8.8 %; 19.2 % |
| b5, roll split off | same as b5 | | | | | same | | |
| **spike** | **pass 0** | FAIL 62–72 | pass ≤ 0.5 | pass 0/0/0 | pass 0 | **pass 2.1** | pass 0 | **1.1/3.7/3.0 %**; 20.5 % |
| control: b5's lean, notched | pass | FAIL | pass | FAIL 6.9/1.4/−0.7 | pass | pass 2.0 | pass | 7.7/5.8/10.8 % |
| control: post embedded (no notch) | **FAIL 56–58** | FAIL | pass | pass | pass | pass | pass | 1.1/3.7/3.0 % |
| control: post 15 mm proud | pass | FAIL | **FAIL −15** | pass | **FAIL 15** | pass | pass | as spike |
| control: post 12 mm set back | pass | FAIL | **FAIL 12** | pass | **FAIL −12** | pass | pass | as spike |
| control: 18 mm ledge | pass | FAIL | pass | pass | pass | **FAIL 14.6–17.9** | pass | as spike |
| control: b5's circular tube on the spike | pass | FAIL | pass | pass | pass | **FAIL 8–40** | pass | 1.5/3.9/2.8 % |
| control: roll not sunk (`noembed`) | pass | FAIL | pass | pass | pass | **FAIL 41 at the 30°/150° corners** | pass | as spike |

What separates b5 from the spike, and why:

- **Contact (`mounted_on` without `covers`).** b1–b5 put the post inside the fabric block: the block occupies the post's place, which is the owner's "block juts out beside and in front of it". The embedded control shows contact catches this whatever the post's shape. It is blind to the lean (the lean control passes).
- **`continues_into`.** It catches b3–b5's inner ledge (the §2.1 row "a ledge where the roll meets the cavity cut"), the ledge control and the circular tube. It does so only if:
  - it is read on the union of both parts;
  - its window runs from 40 mm below the plan's seam to 40 mm below the build's own top, not ±δ around the plan's seam (b5's junction is 52 mm above the seam the trace implies, and the first prototype's ±30 mm window passed b5);
  - probes cover the rising back corners along the wall's normal. The axis-aligned probes alone passed the `noembed` slit.
- **`flush_with` side** at z 300: 12–17 mm on b1–b5 against 0. At z 400 the margin is only 0–0.4 mm, and the lean control fails by 1.9 mm. Keep the probes low, where the bend is.
What is not shown, or does not separate them:

- **A3 widths.** The spike's 1.1–3.7 % is circular: its silhouette was built from the corrected photo 00 it is scored against. The only independent numbers are:
  - b5 is off by ≥ 6.4 % under all three fits (b1–b4 ≥ 8.0 %);
  - the lean control is off by 5.8–10.8 %;
  - against the raw photo every build fails, the spike included (19–21 %).

  So no good/bad margin is shown for G2a.
- **`flush_with` front.** b5 passes (0.5–4.3 mm), as §5.5 predicted.
- **`covers`.** It fails the real chair as well, and this rests on the photo, not only on the spike. Photo 00 shows a fabric arm front of 42–100 mm inboard of each 33–41 mm post above the seat, and photo 08 shows the arm end wider than the post top (§4). A corner post spans about a third of the arm end (spike shortfall 62–72 mm; b5 36–40 of 121–136 mm). This is the geometry, not the welt line.
- **A build without a roll.** b1 and b2 pass `continues_into`: their wall simply continues. `flat_arm` fails only through the width test. Both relations below are needed:
  - an absent plan part is JOINT_UNMET;
  - the section width is compared with the plan's roll width. Here the probes measured b1–b5 walls of 131–187 mm against about 100 planned, and the spike at 105–115 mm.
- **The `continues_into` widths, above against below the seam.** Both samples fell in the wall for b5 (134 against 134 mm).
- **forma's contact kinds.** For the two mirrored, correctly notched posts, forma reports FlushContact on the left and Intersecting (with a PART_INTERSECTION warning) on the right, while the probes read 0 mm on both. forma's contacts cannot stand in for A2, and a correct notch can still draw a warning.
- **In-run A3 against the agent's own trace.** Only `rim_top` was traced, and every build follows it within 3–14 mm.

## 6. Clay previews (A5)

The epilogue is `<part> = <part> | mat("clay", color=(0.80,0.77,0.72), roughness=0.9)` for every part with an identifier
name, appended to the evaluated script for the three render steps only. Measured with the real job in the docker sandbox
(`--cpus 1`), three runs each:

- b5: job 1.38–1.42 s; three clay views 0.86 s (281–291 ms each).
- spike: job 4.55–4.79 s, of which the failed union attempt is 2.3 s; three clay views 1.55–1.72 s (515–578 ms each).

This is about 1 % of the 150 s budget, and each view is far under its 20 s cap. On the clay sheet the ledge, the flat
arm-front blocks, the post at the corner of the block and the inward-leaning legs of b5 are plain; in the dark previews
they were not. Blender's six views take 30 s on this machine (16 threads), against 146 s on the production runner's two
threads. Per-build Blender stays out, as the spec says.

## 7. Recommended changes to spec §5.4–5.6 and §8

§5.4 (A1):

- **forma text.** Add `sweep` and `loft`'s `segs` with their real behaviour: every loft section is resampled to `segs` evenly spaced points (pass `segs=128` and evenly spaced sections). Also state that `sweep` rolls the section on a path that rises while it turns. Do not promise that `add()` joins sweep pieces. Owner decision: whether the pinned forma gets an up-vector option for `sweep`. That would be a patched, re-pinned GPL binary; until then, the pieces rule applies.
- **Upholstery rules.** `subsurf` only on swept or lofted primitives, never on booleaned shells, and level 1 only (level 2 breaks the 50k budget). Not `crease=true`, which fails strict on booleaned shells. Before a joint is checked, rounding must not move a joint face by more than the joint tolerance.
- **Part identity.** It is necessary, and it goes further than the spec says. Plan parts must be exempt from the worker's same-material union and from its "join them with add()" note, not just from the prompt's `add()` instruction. The roll pieces and the shell are Intersecting, so the union runs (2.3 s), fails strict and gives advice that cannot work.

§5.5 (A2):

- **`mounted_on`.** Contact along the face normal at a's centre, |gap| ≤ 5 mm, with embedding (b's surface in front of a's contact face) as a failure. Make `covers` optional, for a part that caps a whole section end (an arm cap). For a corner post, use contact plus `flush_with` on two faces (front and outer side).
- **`flush_with`.** Read b on a parallel line 10–15 mm beside a, outside a. Put the probes where the shape differs: the lower post, z ≤ 300. At z 400, b5 is 0–0.4 mm over the tolerance.
- **`continues_into`.**
  - The seam is a curve (`rim_top` less the roll thickness), not "axis + position".
  - Read the surface steps on the union of a and b, along the wall's normal.
  - Window: from 40 mm below the seam to 40 mm below the build's top.
  - ≥ 5 probes spread over the whole seam, including the rising curved corners.
  - Compare the section width with the plan's declared roll width.
  - A plan part the build does not have is JOINT_UNMET; a wall that merely continues must not pass.
  - The above/below width-agreement test is a secondary signal only.
  - Validate the final form blind, on a new run's builds. Here it was fixed after a first run that passed b5.
- **Tolerances.** 5 mm works for contact, flush and continuity. The spike's worst is 2.1 mm; the failing builds and controls miss by 5.4 mm (b5's side at z 400) up to 64 mm. The seat-to-post front check is marginal at 5 mm (b2–b5 at −4.7).

§5.6 (A3) and §8 (G2a):

- A 4 % gate against hand-annotated, uncorrected photos cannot work. The perspective factor across the height of photo 00 is 14–20 %, and the raw comparison fails the spike (20.5 %).
- With fitted cameras, b5 is ≥ 6.4 % off under every fit, but the spike's score is circular and the fits disagree by up to 7 % at the floor. So no tolerance can be set from this run.
- G2a should compare against a matched camera (`frame-camera.ts`) per photo, with silhouettes annotated or segmented independently of any build, and compare front-zone silhouettes, not the orthographic whole-model width. The tolerance should be calibrated on the test set (§10), not fixed at 4 % now.
- Side widths need matched cameras too: the set has no side elevation.
- In-run A3 needs `front_silhouette` and `side_silhouette` profiles to be required for curved products. With only `rim_top`, it checks nothing that matters here.

§2.1: replace "bends inward ~60 mm then runs straight" and "bottom:top 0.82" with the corrected reading in §4. The 0.82
is an uncorrected pixel ratio. The corrected 0.89–0.93 lies nearer the agent's 0.94, and the legs splay out by an
estimated 15–28 mm. A matched camera settles it.

## 8. Limits

- The spike is one hand construction tuned against this chair, and the probe implementation was revised after seeing b5 pass (§5). The controls exist to keep the separation from resting on the spike alone. They were built after the revision, so they show what the probes can catch, not a blind result.
- The spike's arm front beside the post is a roughly constant 60 mm strip, and its cavity wall leans outwards. Photo 00 shows 42 mm at z ≈ 375 growing to about 100 mm at z ≈ 510: the arm thickens towards the roll. The joint verdicts do not depend on this; the clay sheet would show it.
- The cameras are 4-parameter fits to 4 numbers with one assumed width (post-top half-width of 370, 375 or 385 mm), so the corrected silhouette has a band of about ±3 %. The table gives all three fits.
- Blender renders show the declared colours only. No swatches were applied.
- Timings are on this workstation's docker, not the production runner.
