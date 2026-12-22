# Curved and soft products: review of the proposal, measurements, and the plan

> Plan by the architect model after the owner asked for deeper thinking (2026-12-21). Offline tests and scratch evidence live
> outside git under `/home/ulas/work/oc27-tmp/arch/curves/`. The owner has not decided K1-K3 yet; C1 (masks) proceeds as OC-30 step 6.

Chief architect's review of `02-orchestrator-proposal.md` (and the owner's `01-owner-document-flito.md`).
Date: 2026-12-21. No repo edit, no paid AI call, no image-to-3D generator, no download. Everything written by this
work is under `/home/ulas/work/oc27-tmp/arch/curves/` (`tests/` scripts, `out/` results, `tools/forma` = a copy of the
repo's pinned forma 0.4.6 binary, sha256 `e6d845b1…` as in `infra/vendor/forma/SOURCE.md`).

Tags used throughout: **[M]** measured for this document; **[C]** read in the code (a sub-agent traced it, I re-opened
the three load-bearing places); **[D]** taken from an existing document, not re-checked; **[E]** my estimate;
**[A]** assumption.

Two facts frame every number below:
- **No product has both kinds of input.** Batch 1 is 1080×1920 showroom video frames with no metadata and "typical"
  sizes (all 17 are `match: typical`, ±70–200 mm) [M]. The captures with phone pose and depth are other products
  (the owner's chair, his sofa, a sehpa). So "phone depth would fix M54" can only be an estimate until step C0.
- **Batch-1 sizes are guesses**, so every photo check on batch 1 is a ratio, never millimetres.

---

## 0. Where the proposal is wrong, in one page

| # | Proposal says | Finding | Basis |
|---|---|---|---|
| P-a | "The app must also record the phone's position and, where supported, depth." | **Already recorded.** Every guided-capture still has a camera-to-world pose, lens intrinsics, a 256×192 LiDAR depth map with confidence, a product mask and the confirmed box. **None of it travels with the photo set**: the upload copy is "upright, inside 2048 px … with no metadata", the photo-set body is slots + photos only, and the DETAILED round gets name, category, declared size, slots and photos. What is missing is transport with the photos, a consent text, and use. A test-only route (`vendor/product-captures/skeleton` and `submit`, 404 unless `PRODUCT_DEPTH_CAPTURE_API_ENABLED`) already accepts the manifest and depth files, and `packages/photo-model/src/fit/` holds a fusion for turned products. Their field record: the owner's chair ended `too_few_aligned`, his sofa sent nothing (`NO_MASK`) [D gate-a-notes]. Recorded is not yet usable. | [C] `ProductDepthCaptureStore.swift:904-912`, `depthCapture.ts:158-161`, `ProductDepthCapture.swift:33-35, 811`, `photoModel.api.ts:260-261`; first-hand grep: no reader of pose, intrinsics, depth or EXIF in the non-test files of `apps/api/src/photo-model` or `apps/worker/src/photo-model`; [M] the sofa capture's `manifest.json` |
| P-b | "Depth on phones that support it" as an extra | The guided capture **only opens on LiDAR iPhones** (`guidedEntryShown` requires `supportsFrameSemantics(.sceneDepth)`). So today every guided capture has depth, and every other vendor (non-Pro iPhone, Android, library photos) has neither pose nor depth; library photos are stripped of EXIF and the focal length is not even on the allow-list. There is no ARCore code. | [C] |
| P-c | "Code traces the edge in the photo and extracts the real curve; the body is woven from curves measured from the front, the side and the top." | There is no top photo, and no straight front and clean side for any upholstered batch-1 product (0 of 7; 2 have a straight front, 2 a usable side; all are shot from above). A traced outline of a rounded body is the rim seen from that viewpoint, not a curve on the object. Outer outlines can be extracted (SAM 2.1 handled white bouclé on white tile), but only 5 of the 17 photos tried (six products) were whole and clean. Inner boundaries were not found: a point on the seat or the arm returned the whole chair as the confident answer. | [M] T3 |
| P-d | "Code corrects the curve until the outlines agree; no AI call." | **Unsafe without a measured camera.** On M54 the outline fits equally well (within 0.02 IoU) for camera pitches 11–29°. In a controlled test, a camera believed 6–8° wrong made the fit move *correct* geometry by 40–150 mm and score better than the truth. | [M] T2 |
| P-e | "Because the camera cannot be solved from photos, depth from the phone is required." | Half right. The camera does not need solving at all for in-app photos: the phone measured it. The right conclusion is "send the pose", not "add depth capture". Depth is then the stronger half: it measures the curve instead of bounding it. | [C], [M] T1 |
| P-f | "These models take shape straight from pixels; ours guesses numbers." | The contrast is real but the mechanism is misnamed. They do not measure pixels; a learned shape prior is conditioned on them. The part we can copy is the dense, non-parametric surface and the fact that the result is consistent with the input view. The prior itself cannot be copied (§2). | reasoning + [D] owner document |
| P-g | "Merge steps 6 and 7 into one job after steps 2 and 5." | The order needs a different change: (1) masks before everything (also forced by today's step-2 gate), (2) transport of what the phone already measures, (3) sections from depth, (4) builders fed by sections. Merging 6 and 7 hides that 7 has no input to build from until (2) and (3) exist. | §6 |
| P-h | (not in the proposal) | 4 of the 34 curved defects are topology (M54's arms built as logs on top of a body), 5 were cut by budget or context, and 7 are low-contrast detail. No curve measurement fixes those. Vendor behaviour also decides the result: in 10 of the 17 photos tried (six products) the frame cuts the product, and on the owner's sofa four scatter pillows hid the whole back. | [M] T3, §3 |

What the proposal gets right: the agent should not invent curve numbers when a measurement exists; unseen surfaces are
filled and marked (rule 40b); the AI keeps naming parts and choosing materials; and measurement is our advantage over a
generator.

The owner document: its first ratio survives, its second does not. Back top / waist: photo 1.25–1.28 against the
sc-4e build's 1.03–1.14 over every plausible camera [M] (document: 1.34 against 1.12). Widest / height: photo
0.63–0.65 against a model range of 0.61–0.70 over the same cameras [M]: not a difference (the document's 0.80 came
from a fixed render view). FLiTo's and TRELLIS's licences were **not checked** by me; nothing below uses either.

---

## 1. The offline tests

Bars and kill lines were written to `tests/PREREG.md` before any test ran. T7 was added afterwards and is exploratory.

| Test | What | Result | Against the bar set in advance |
|---|---|---|---|
| T1a | OC-13's fused chair cloud (turned chair, ICP-tracked): 4 horizontal slices through the backrest | Face noise 5.1–7.9 mm RMS, p95 10–15 mm. Systematic artefacts: flying points at both edges and a 30–60 mm ghost tail on one side. | PASS (≤ 10 mm), with the artefacts noted; in-sample cloud |
| T1b | Owner's sofa (static, iPhone with LiDAR, 6 stills + 311 recorder frames at 2 Hz), ARKit poses used as they are, plain accumulation, 1 cm voxel vote | Sections are clean and continuous (sheet `out/t1b_sheet.png`, views `out/kan_cloud_views.png`). Seat top at x = 0: 363–375 mm along the depth, band σ 8.3 mm. **Front bow measured: 62–65 mm sagitta over a 1.65 m chord** (82 mm at the plinth, 56 mm higher up; the figure depends on the chord, see C8's side finding). The fitted curve repeats: odd against even frames 4.4 mm median (max 22), first third against last third 7.0 mm (max 26), bow 63.7 / 59.2 mm. Raw band σ on the steep faces 13.5–14.3 mm. Width: the right outer face is at +1.10 to +1.12 m; the left outer face was never shot, and what my first rule took for it is the side wall (points up to 1.2 m high at −1.22 to −1.30 m). Seen extent 2.22 m, to the wall 2.34 m, tape 2.35 m: **not a check**. | Seat top PASS. Raw band on front and arm MISS the 10 mm bar (13.5–14.3). Still-to-still 17.5 mm median (bar 15): MISS. No kill line hit (40 mm). Tape: **no dimension could be checked cleanly** (left side and rear against walls, back under pillows). These numbers are repeatability, not accuracy; the only absolute figures are OC-13's chair (−2.6 / −1.7 / −1.0 cm) [D]. |
| T1b′ | The same section from the **6 stills only** (what the vendor build already writes) | Bow 65.3 mm against the recording's 65.4; position off by 13 mm median, 20 mm p90. One still alone: bow 68 or 40 mm. | not pre-registered |
| T2 | M54: SAM mask (front, diagonal) against the final build's outline over 7,905 cameras | Best IoU 0.906 / 0.888. Cameras within 0.02 of the best span **pitch 11–29°**, distance 3–7 heights. Of 12 width rows, only 1 (front) and 3 (diagonal) differ by more than the spread over those cameras: the waist under the fan back. The best cameras sit on the grid's edge (distance 7 heights, roll ±4°) and the model being fitted is wrong; pitch at the best is 17–23°, which does not reproduce the documents' "25–40° from above". | The kill rule had two clauses. Pitch span over 8°: met (18°). Profile moving by more than half the difference: **not met on the waist row** (spread 0.043 against a difference of 0.152). So by the rule as written the flare defect is detectable and auto-fit is not killed by T2 alone. |
| T2s | Synthetic: the build is the truth; the fitter believes a wrong camera and may change depth, back lean, back flare | Pitch −6°: lean +15° (150 mm at the top), flare +75 mm, IoU 0.959 against 0.946 for the truth. Yaw +8°: depth −120 mm. Distance 1.8 for 2.6 heights: depth −40 mm, lean +5°. With **two views of known relative pose** and the same error on both: truth kept in 2 of 3 cases, lean −5° in the third. | **not pre-registered**; it is my evidence for not fitting without a measured camera (§2 Q7) |
| T3 | SAM 2.1 (local checkpoint, Apache-2.0), hand boxes, 17 photos of 6 products; scored **by eye**, no hand outlines exist | Outer outline: 5 whole and clean, 5 clean but cut by the frame, 3 occluded by a neighbour, 4 ambiguous (bedding in or out, speckle; M20 front score 0.78 with 121 pieces). Inner boundaries from one point: whole product as the top answer in 4 of 5 valid prompts; a seat-like region only as a low-score candidate (0.26–0.34) in 2. | — |
| T4 | forma 0.4.6 `sheet` from **measured** grids of the sofa cloud, `--strict` | Front (35×7 points, t = 60): strict-clean raw, 976 triangles. Arm (11×21, t = 40): **raw fails** ("self-intersecting surface"), passes after smoothing that moves the grid 17.6 mm RMS; 920 triangles. | ran (forma available); 4 of 5 strict-clean |
| T5 | Shape from posed photos without LiDAR (visual hull; plane-sweep stereo) | Run after the plan was accepted, on the one sofa. Hull: kill line met. Dense stereo: not validly tested. SIFT on the 12 MP stills: 21 verified matches on the sofa, depth 4–5 % off LiDAR. Table under C8. | K3 and K6 unchanged (nothing positive shown) |
| T6 | Camera from mask + box + gravity against the ARKit pose | **Not run.** | open (step C8) |
| T7 | Outline over the photo with the phone's own camera: cloud projected into the stills against a SAM mask prompted by the projected cloud | Along the sofa's lower front edge the two outlines run parallel within 4–7 mm (MAD) on three stills. A constant 47–67 mm offset remains. Converted to height, the mask's lower edge is 61, 77 and 65 mm above the floor on the three stills, and the cloud's front face steps back 15–20 mm below about 55 mm (a recessed plinth). If the mask ends at that step the absolute disagreement is 4–20 mm; that is an inference. Whole-outline IoU 0.56–0.70, dominated by pillows and by my crude 3D crop. | exploratory; absolute accuracy **not settled** |

Other measured facts from T1b that shape the plan:
- The confirmed box on the phone was rotated about 6° against the sofa's own front (tilt −5.8 to −6.4° in every plan
  fit). The product frame must be found from the cloud, not taken from the box.
- The back's front face is absent from every section: four scatter pillows cover it.
- The left arm's outer face and the rear were never shot; the sections show it as gaps, as they should.
- SAM on the same stills gave two ambiguous masks (score 0.71 and 0.79), on the photos where the sofa did not fit.

---

## 2. The seven questions

### Q1. What the generators do, what transfers, what does not

They are trained on millions of 3D assets to produce a dense surface that is plausible for the object class and
consistent with one input image. Three properties give the good shape:
1. **A dense surface, not a few numbers.** Any curve can be expressed. *Transferable:* a surface through a grid of
   points (forma `sheet`) instead of width/height/crown fields. T4 shows it works on measured data.
2. **Consistency with the input view.** The shape is generated in the view's own frame, so there is no separate camera
   problem. *Transferable only with a measured camera* (T2): with the phone's pose we can hold the build to the photo.
3. **A learned shape prior.** It decides everything the image does not: how deep the C of a back is, what the far
   side looks like, where a crease is. *Not transferable.* It is the generator itself, which rule 1 excludes, and it is
   also why its back face, size and tilt are wrong.

What we lose without the prior, honestly: for a product known only from ordinary photos we have nothing that turns an
ambiguous outline into a plausible curved body. That path stays the agent's reading. What we have instead, where the
phone measured: the visible surface itself, in millimetres, which a generator does not have.

Their weak texture is the mirror image: lighting baked into colour. Our library approach already avoids it.

### Q2. The curved defects of batch 1, counted

34 of the 100 recorded defects concern a curved or soft form at body scale (26 on the seven upholstered products, 8 on
the others). Colour, texture and hardware are excluded. 14 of the 34 are major. [M, my classification of `eval-result.json`; one row per defect in `out/q2_defects.tsv`]

| Evaluator's cause | Count |
|---|---|
| reading (misread the photos) | 17 |
| construction (knew, built wrong) | 14 |
| representation (no way to express it) | 2 |
| check missed it (as the primary cause) | 1 |

"No way to express it" is rare. The same 34 by **what was missing**:

| What was missing | Count | Examples | Fixed by |
|---|---|---|---|
| A. Visible in the outer outline of a supplied photo | 14 | M54 fan back and channel tops, M32 arm scroll, M20 rail rising into the wing, M09g wire loops | detected by an outline check with a measured camera; built only with a curve-driven builder |
| B. Needs a section toward the camera (depth) | 9 | M20 round rolls built as blocks, M24 puffy bands, M05 crown and bullnose, M54 seat thickness | depth sections + builder |
| C. Topology: what is one piece, what continues into what | 4 | M54 arms as logs on a body, M32 fold-over headrest, M09g shell behind the pad | naming by the AI; a section is evidence, not an answer |
| D. Low-contrast inner detail | 7 | M24 vertical seams, piping, reed ends, arch motif | material normal maps for 5; 2 stay open |

Cross-cuts: 5 of the 34 were known to the agent or reviewer and lost to budget, context or an unapplied finding
(M09g tub corner, M54 seat and channel tops, M32 arm, M24 overhang). In 3 of the 7 upholstered products the review
passed the main curved error as "ok" (M54 arms, M20 rails, M32 headrest).

What each component reaches, at most:
- Outline check with a measured camera: flags the 14 of A. On batch-1-style input without a camera it reaches only
  the grossest (T2: one to three of twelve rows on M54).
- Depth sections: give a measured target for A and B, 23 of 34 **at most, and only for a guided capture; none of the 17 batch-1 products had one**.
- Curve-driven builders: needed to *build* those 23; nothing is fixed by measuring alone.
- Review or questions: the 4 of C. Today's step-5 gate missed M54's arms.
- Run control (step 0): the 5 budget cuts.

### Q3. Can edges be traced from ordinary showroom photos?

- **Outer outline: yes when it is there.** SAM 2.1 was right on white bouclé against white tile (M05) and on thin wire
  (M09g). It fails for reasons no segmenter fixes: the frame cuts the product (10 of 17 masks touch the border),
  a neighbour covers it (3), or "the product" is unclear (bed with or without duvet: three different answers on
  M20's three photos).
- **Inner edges: no.** Arm to back, seat to arm and channel seams are cream on cream; the confident mask is the whole
  product. The proposal's "the agent says *this is the back's edge*, code traces it" works only for the outer rim.
- **Perspective without a camera.** A traced outline cannot be turned into millimetres or into an elevation. Only
  ratios along the outline survive, and only when they exceed the camera spread (T2).
- **"FRONT" photos are 30–40° obliques from above.** 0 of 7 upholstered products have both a straight front and a
  clean side.

Conclusion: on ordinary photos tracing gives a *check* (a few ratios), never the curves to build from.

### Q4. What is observable from what

| Source | Observable | Stays a guess |
|---|---|---|
| Outline, no camera | ratios along the outline larger than the camera band (M54: back top / waist), left-right symmetry, the count of lobes on a rim, whether legs splay | every size, lean against camera pitch, depth, any plan curve, anything concave |
| Outline + measured camera, one view | where the rim lies in the plane facing the camera, with 4–7 mm scatter at 2–3.6 m (T7); the absolute error is not settled (4–20 mm if T7's inference holds); heights, widths, splay | position along the viewing ray; concavities; the hidden side |
| Several posed views | the visual hull: outer shell, lean, outer plan outline where views surround the product | every concavity (seat well, the inside of a C back behind its own wings, quilting); upper surfaces are over-estimated because no view is from above |
| Depth (LiDAR) with pose | the visible surface itself, concavities included, to 4–8 mm after fusion and about 15 mm from stills alone; plan curves without a top view (the sofa's 62–65 mm bow) | relief under about 10 mm; thin, shiny, black or glass parts; whatever was not shot or was covered |

The example in the brief: with a front and a side view only, the depth of a C-shaped back is bounded by the side
outline's outermost extent, which is the wings. The curve inside is a guess from outlines and a measurement from depth.

### Q5. Does fused depth and pose from the phone give usable cross-sections?

**Yes for large upholstered products that stand still** (T1b, one sofa): curves repeat to 4–7 mm with the 2 Hz
recording and to about 15 mm from the six stills' own depth maps. That is enough for bows, rakes, arm rolls and
crowns of 20 mm and more, and not enough for piping.

OC-13's dents and broken legs came from three things this plan avoids: a turned product re-registered by ICP, thin
legs, and a Poisson *mesh* used as the model. Here the product is static, the parts are thick, and the cloud is only
measured from; a smooth curve is fitted per section. OC-13's own part-based rebuild (cloud for sizes, AI for shapes,
bounding box within 1 cm) is the precedent.

Devices [C]:
- **LiDAR iPhone, guided capture:** pose, intrinsics, depth, mask and box per still exist today. The 2 Hz recorder is
  test-build only and is never uploaded. The repo also has a fusion for turned products (`fit/fusion.ts`: floor-plane
  ICP at 2 cm voxels with a free-space gate), built for sizes; its one field use failed.
- **Other iPhones and Android:** no guided capture at all. ARKit and ARCore can give pose without LiDAR, but nothing is
  built and T5 was not run.
- **Library photos and plain camera:** nothing. EXIF is stripped by the app and again by the server.

### Q6. Building a surface from measured curves

- **Target primitive:** forma `sheet(grid, t, closed)`. One agent-written `sheet` shell passed strict in batch 1 (M05,
  shape 3) [M]; T4 built two more from measured grids.
- **Strict:** raw measured grids are not safe. The arm failed until its grid was regularised. The builder therefore
  fits (monotone resample, minimum radius above the thickness, bounded smoothing) and **reports the fit residual**; a
  residual above the limit is a line, never a silent change. Not tested: `closed=true`, rounded ends, joining two
  sheets (OC-30 A2: `add` on swept pieces and `cut` on lofts fail strict), thick pads.
- **Triangles:** about 1,000 per surface [M]; 15–20 surfaces stay far under 50,000.
- **Separable parts:** one surface per named part through `named()`; plan mode already keeps parts un-united.
- **Materials:** f4 projects from the part's principal axes, so it applies to any mesh; scale and grain direction on
  a strongly curved sheet are **untested** and are part of C4's gate.
- **Filled regions:** a section's unseen span is closed by mirroring or by the builder's default and tagged, as OC-13
  did (`filled_unseen`), per rule 40b.

### Q7. Would automatic outline fitting converge or absorb camera error?

Without a measured camera it absorbs it (T2, T2s). It is safe only when all of these hold:
1. the camera is measured by the phone, not fitted;
2. the product's frame is solved first as a rigid fit (the sofa's box was 6° off) and frozen;
3. at least two views with known relative pose constrain each parameter, or the target is a depth section;
4. few, bounded parameters per part, each tied to a named section;
5. masks flagged cut, occluded or ambiguous are excluded;
6. a held-out view must improve too, otherwise the change is discarded;
7. a difference inside the camera and mask uncertainty band changes nothing.

On photo-only input none of 1–3 holds, so there is no automatic fitting there, only lines.

---

## 3. Verdict on each point of the proposal

| Point | Verdict | Change |
|---|---|---|
| 1. Trace the curve from pixels | **Replace.** Tracing yields checks, not curves (Q3). | Curves come from depth sections when the capture has them. The agent names the part and its span; code cuts the section. |
| 2. Build surfaces from curves | **Keep, with a real input.** `sheet` works (T4). | Builders take measured polylines, regularise, report the residual. "Front, side and top curves" is dropped. |
| 3. Code closes the difference | **Restrict.** Not to be used without a measured camera (T2s). | Conditions of Q7. First use is a check that produces lines; fitting comes after its own gate. |
| 4. Depth from the phone | **Keep and correct.** Nothing to add to the recorder; send what exists. | Transport + consent text + server use (step C2). |
| 5. Mark what was not seen | **Keep.** | Already rule 40b and OC-13 practice. |
| Plan change | **Change differently.** | §6. |

---

## 4. Recommended plan

Days are working days for one implementer with the usual spec, architect review and code review. AI cost is the change
per run. Every gate is offline and fixed here; thresholds are not to be tuned on the 17 batch-1 products.

### C0. Three captures that have everything (owner, half a day; engineering 1 day)

- One armchair, one sofa, one bed, shot with the test build (recorder on), product standing still, pillows and bedding
  removed, plus 5 tape dimensions each and **one curve measured with a straightedge** (a bow's sagitta or a back's rake).
- Purpose: the only way to measure this plan end to end. Without it every later gate is in-sample on one sofa.
- AI cost: 0. Kill: none; without C0 the plan stops at C1.

### C1. Product masks = OC-30 step 6, pulled before any paid run (6–8 days)

- One component, SAM 2.1 only, three consumers (§5.2). Flags per photo: `cut` (mask on the border), `ambiguous`
  (score under 0.9 or more than 20 pieces), `occluded` (posed captures: the mask against the projected cloud; photos:
  not decidable, so the precheck is asked).
- AI cost: 0.
- Gate: OC-30 step 6's own (median outline distance ≤ 1.5 % of height on 20 hand outlines), plus: every photo I
  labelled cut is flagged (10 of 17), and the three ambiguous masks seen here (M20 front, sofa stills 4 and 5) are
  flagged.
- Kill: under 70 % of whole photos pass, or more than one cut or ambiguous photo in ten goes unflagged. Then masks
  serve materials only.

### C2. Send what the phone already measures (mobile 2–3 days, API 2–3 days [E], one legal text)

- Stage 1, per in-app still: intrinsics rescaled to the upload copy, camera-to-world transform, box, turn fields.
  A few kilobytes. Stage 2: the still's depth and confidence maps (245 KB raw each; about 3 MB for 12 stills, less as
  16-bit PNG). Stage 3, only if C3 shows the need: a cloud fused on the phone to 1 cm (about 1–2 MB) from the frames
  the recorder already sees.
- Reuse: the app already builds this payload for the test route (`skeletonRequest.ts`: manifest v2 and the view
  frames' depth files) and the API already parses and bounds it (1 MiB a file, 80 files, 256×192). New: attaching it
  to the photo set (index mapping to the upload copies, storage and retention with the evidence set).
- Static products first. `fit/fusion.ts` resolves a turned product, but its one field use failed, so turned captures
  wait for a gate of their own; upholstered pieces are rarely turned.
- Rules: this is rule 40a's own workflow (stills with depth, pose and masks, fused on the server), which replaced rule
  35 through 39a; rule 40e is the open consent point below.
- AI cost: 0.
- Gate: round trip: the declared box's corners projected with the uploaded numbers land within 2 px of the same
  projection on the phone, for both orientations; library photos carry `null` and the run is unchanged.
- Blocker, not a kill: the released consent text v3 says file metadata is deleted, and the CLO opinion called poses
  and depth "not covered" [C]. Until a new text is released this runs for the owner's and the team's captures only.

### C3. Sections from posed depth (4–6 days [E], server, CPU; reuses `fit/depth.ts`, adds the sections)

- Mask gates the depth pixels; points go to the world with the phone's pose; the product frame is fitted from the
  cloud (not the box); sections are cut where the agent's named parts are: plan curves at heights, profiles at
  stations, one section set per part. Output per section: a polyline, a per-point spread, seen / not seen.
- AI cost: 0.
- Gate on the three C0 captures: at least 12 of 15 tape dimensions within 15 mm; each straightedge curve within
  max(10 mm, 20 %); sections from the stills alone within 20 mm median of the recorder's; seen share of the shot side
  ≥ 70 %.
- Kill: median tape error over 30 mm, or the stills-only sections over 30 mm with stage 3 not available. Then depth
  is used for checks only (C6) and the builders stay on the agent's reading.

### C4. Builders fed by sections = OC-30 step 7, re-scoped (spike 3 days, then 6–8)

- `wall`, `pad`, `roll` take polylines and emit `sheet` grids (or lofts for thick pads), regularise, name the part,
  close and round the ends, and report the fit residual.
- AI cost: 0 by itself.
- Gate: on the C0 sections jittered by the measured noise (σ 8 and 15 mm, 200 draws each): ≥ 95 % strict-clean;
  fit residual ≤ 10 mm RMS; ≤ 50,000 triangles per product; f4 on the curved faces with pattern scale within 10 % and
  the grain along the part; p1 and p2 hashes unchanged.
- Kill: under 80 % strict-clean, or strictness needs a residual above 15 mm. Then the geometry track stops as OC-30
  step 7 already says, and the reason is written down.

### C5. The agent stops writing curve numbers when a measurement exists (`sc-6a`, 4–6 days)

- With sections present the agent states: the parts, each part's span in the box, the builder, what continues into
  what, and the materials. Code fills the curves. A typed curve value is ignored with a line when a measured one
  exists (OC-30 rule 5: what is measured wins). Without sections the contract is today's.
- AI cost: fewer output tokens on upholstered runs; **estimate** −0.1 to −0.3 USD, unmeasured.
- Offline gate: with the parts named by a person, the compiled model of each C0 product lies within 15 mm median of
  the posed outline on stills whose depth was left out, and the owner prefers its clay over the current build of the
  same capture on 2 of 3.
- Paid stage, only after that: 3 products × 2 arms, about 12–15 USD.
- Kill: the owner does not prefer it, or agents in the paid arm ignore the contract on 2 of 3.

### C6. Measured checks in place of asked ones (3–4 days)

- Step 5's build readings (lean, plan, profile, gaps, columns) are reused on both sides: the build against the
  **cloud**. Lines first, as OC-30 rule 2 says.
- The `sc-4e` overlay is drawn with the phone's camera for every posed photo. The "side and diagonal cameras are
  blocked" ruling of §5.0h is lifted for posed captures **only if** the C0 captures show an absolute outline error
  within 15 mm on a taped feature in at least 80 % of stills. T7 shows 4–7 mm scatter and leaves the absolute error open.
- AI cost: about the `sc-4e` figure, 0.03–0.09 USD on a COMPLEX run [D].
- Gate: the C0 models perturbed (lean ±5°, bow ±30 mm, roll radius ±20 %, one part removed): ≥ 90 % produce a line,
  none on the unperturbed models.
- Kill: false lines on unperturbed models that a wider band does not remove without losing the 90 %.

### C7. Photo-only products stay honest (2 days)

- Library photos and video frames keep today's route with masks, V1 and f4. One addition: outline ratio lines on
  photos flagged whole and unoccluded, with the band taken from the camera spread as in T2. Never a refusal, never a
  fit.
- The model carries "shape estimated from photos" in its data, so the vendor and the admin know which kind it is.

### C8. Phones without LiDAR: research with a kill line (not scheduled)

- T5 and T6 on the existing captures: hull sections against the LiDAR sections; camera from mask + box + gravity
  against the phone's pose.
- Kill: hull over 30 mm median on convex outer faces, or camera error over 60 mm or 5° on more than 30 % of photos
  (step 9's own line). Then those devices stay on C7.

#### T5 result (run 2026-12-21 after this plan was accepted; bars in `tests/PREREG-T5.md`, written first)

Owner's sofa only (the one static, posed capture used; the sehpa capture is also static and was not run). LiDAR depth
was hidden from the methods and used afterwards as the reference. **One sofa, shot from the front and the right only
(camera azimuth −47° to +88°), against a wall, with pillows on it: this does not generalise.**

| Step | Result [M] | Against the bar |
|---|---|---|
| Finding the product without LiDAR | The declared box as the only locator failed: SAM masks scored 0.82 median and 80 of 89 broke into more than 20 pieces (the box was 6° off and about 0.4 m in front of the sofa). One box on one frame (a vendor's tap) carried by SAM 2.1 video propagation: masks on 185 of 311 recorder frames, clean where they exist. Re-prompting lost frames from a first hull: 223 of 311 frames and 4 of the 6 stills. | — |
| H. Visual hull, 1 cm voxels | 25–73 masked views (of 30–100 given): the LiDAR front face lies 36–37 mm (median) from the hull, 78–98 mm at p90; the hull's front is 67–77 mm too far forward. Right arm: about 400 mm, i.e. carved away (cut by the frame and covered by the next sofa in many views). Seat well: 75–78 mm. Share of the LiDAR surface within 20 mm: 9–10 %. With the 4 usable stills or 8 of 12 frames: 65–83 mm on the front, 6–7 % coverage. | B2 and B3 **missed** on every view set. **Kill line met** (over 30 mm on the convex outer faces). |
| H. Front bow and seat | Bow over all view sets and both carving rules: **34–100 mm**; 7 of 11 inside the pre-registered 49–78 mm; the stills alone give 84–86 mm, outside. Seat top 540–580 mm against 384; seat depth 640–700 mm against 802 where it could be read at all. A concave back is not seen by construction. | B1 **missed**: bow not reliable, seat depth off by 100–160 mm |
| P. Dense plane-sweep stereo, own code, recorder frames 512×384 | 1–3 % of product pixels accepted, 44–106 mm from LiDAR; no front bow. **Not a valid test:** its control failed (textured pixels off the product: 0.4–0.6 % accepted, 63–84 mm), and at this size one pixel of disparity is 39–145 mm of depth at 2.5 m for baselines of 0.45–0.12 m, so it could not meet a 15 mm bar on any surface. | **unsettled**, not killed |
| S. SIFT on the full 12 MP stills (pre-registered) | Keypoints per megapixel: 339–1,004 on the fabric against 3,460–3,713 off it. Best pair (stills 0 and 1, 0.65 m apart): 450 verified matches, **21 on the sofa**, which fills 26 % of the image. Pair 0 and 2: 113 verified, 2 on the sofa. | 21 points do not make a curve |
| S. Triangulation with the phone's poses | Depth is **4–5 % short of LiDAR** on and off the product (ratio 0.953 and 0.959; 87–98 mm) for the pair 0.65 m apart, and about 3 % long for the pair 1.68 m apart. Verified matches lie 4.3 px (pair 0–1) and 11.7 px (pair 0–2) from the phone's epipolar lines at 4032 px. | B2 missed (bar 15 mm) |
| Checks on that bias | A second method agrees: warping with LiDAR depth, textured product pixels of the half-size stills score 0.10–0.14 at the LiDAR depth and 0.59–0.60 at 5 % shorter. Each still's own depth rim lies on its mask edge within about one depth pixel (−1.0 and +3.8 quarter-size px), so the depth maps are registered to the photos. The bias is therefore consistent with an error of about 3 cm in the phones' relative position (T1b saw up to 26 mm of drift), which triangulation multiplies by distance / baseline and a LiDAR section takes once. **Inference, not shown.** | — |

What this does and does not establish:
- **The hull is killed on this capture.** It needs views all round and an unoccluded product, and it never sees the
  seat well or a concave back.
- By the letter of the pre-registered stereo line (under 20 % recovered or over 30 mm) both P and S meet it. I do not
  call stereo killed: P failed its control, and S used unrefined poses and sparse points only.
- **Stereo is unsettled, with two measured obstacles.** This fabric offers few matchable points even at 12 MP, and
  the phone's poses alone bias triangulated depth by centimetres. Whether plain fabric can be matched at all was *not*
  shown either way: on the half-size stills the median fabric pixel scored 0.01–0.06 at every depth tried, but the
  tried range ended where the textured pixels were still improving.
- Not run: bundle adjustment of the poses, any learned matcher or multi-view network (no licence page was read,
  nothing downloaded), dense matching on the full-size stills, the sehpa capture.

Side findings. T1b's bow depends on the chord: the same LiDAR cloud gives 62 mm over 1.65 m, 53–59 mm over 1.60 m and
50–52 mm over 1.55 m (radius 5.4–6.0 m); under one rule it repeats to a few millimetres. T7b's 47–67 mm offset and
this 4–5 % depth bias are two signals with two inferred explanations; C6's absolute bar on the C0 captures must settle both.

**Verdict.** Nothing here shows that poses plus photos give the curves of an upholstered product, and the hull shows
they do not on this capture. **K3 and K6 do not change**, because no positive result exists, not because stereo was
disproved. A phone without LiDAR could still get C6's outline check from its pose, if the product can be found in
the frames (4 of 6 stills here).

What a vendor would have to shoot for a pose-only method to have a chance: the product away from walls and neighbours,
a walk most of the way round it, the whole product in every frame, loose items removed, and frames far larger than the
recorder's 512 px. That is a harder shoot than the LiDAR one, for a weaker result.

### Calendar

| Step | Days | Can start |
|---|---|---|
| C0 captures | 1 + owner half day | now |
| C1 masks | 6–8 | now (needed by materials anyway) |
| C2 transport | 4–6 + legal | now, beside C1 |
| C3 sections | 4–6 | after C0; offline on the test-build captures before C2 lands |
| C4 builders | 9–11 | after C3's gate |
| C5 contract | 4–6 | after C4 |
| C6 checks | 3–4 | after C3 |
| C7 photo-only lines | 2 | after C1 |
| **Total** | **33–44**, about 20–26 with two implementers | |

Nothing here reaches vendors by 25 December.

---

## 5. Changes to OC-30

### 5.1 Step 5 (closed-question review): not shipped; replaced by measurement where a measurement exists

Today's gate: 6 of 17 major defects contradicted against a 60 % bar, 11 false findings on 17 products, answers from
sub-agents rather than a person [D, `step5/gate-final.txt`].

- **`sc-5b` does not replace the review and refuses nothing.**
- I do not keep "the lean and curvature questions" on the strength of their hits on M54 and M32. Choosing questions
  by how they scored on these 17 is exactly the tuning the owner forbade. The principled split is by source:
  an attribute that can be **measured** (lean, plan bow, profile, gaps, column count, seat height) is measured
  against the cloud in C6 on posed captures, and is not asked.
- On photo-only runs the existing review stays. The frozen catalogue q2 may be re-measured once, unchanged, on the
  held-out products with a person's answers; it returns only as lines and only if it passes its original bar there.
- Topology (4 of 34 curved defects, and the one the gate missed) has no measured source and no reliable asked one.
  It stays the weakest point and goes to the vendor's accept / revise step.
- Kept from step 5: its build readings, as code.

### 5.2 Step 6 (perception): one segmentation component for materials and curves

```
gpu-perception v1: SAM 2.1 only (Apache-2.0), one job at a time beside Blender, masks cached per round, not stored
  prompt   : library photo -> product box from the Haiku precheck
             posed still   -> the declared box projected with the phone's camera (no AI)
  outputs  : mask, crop box (numbers), outline polyline, flags cut / ambiguous / occluded, quality numbers
  consumers: 1 materials : colour regions must lie inside the mask (today's step-2 gate: 35 of 68 bad regions
                           passed because colour cannot tell a pale product from a pale floor)
             2 curves    : outline lines (C7), posed overlay and checks (C6)
             3 depth     : the mask selects the depth pixels of the product (C3); replaces the phone's own mask,
                           which missed legs in OC-13 and gave none on the sofa (NO_MASK)
```

No depth model, detector or multi-view model is added. It moves ahead of every paid run.

### 5.3 Steps 7, 8, 9 and D7

- **Step 7:** helpers take measured polylines. The hand-encoding of M54, M32 and M20 by eye is replaced by the three
  C0 products encoded from their sections; M54 stays as the photo-only control. The owner's clay comparison stays as
  the gate.
- **Step 8:** not scheduled, as before. C5 is its narrowest slice (part → builder + section reference), and its
  result is the evidence for or against the rest.
- **Step 9:** for posed captures the question disappears: the phone measured the camera. For library photos it leaves
  the path; T2 shows a pitch band of 18° from the mask alone on M54. Its test survives as C8.
- **D7** widens from "focal length and gravity, two numbers" to "the pose, intrinsics, box and depth the phone already
  records for each in-app still". It is no longer a small item: it needs a consent text.

### 5.4 Models

The pipeline's move to Opus 5.6 and Sonnet 5.6 at the same token prices changes no estimate here. All quality
statements about agents in this document come from 5.5 runs.

---

## 6. What the vendor does differently

1. **Curved and upholstered products are shot with the guided capture**, on a phone with LiDAR. Library photos give a
   model marked "shape estimated".
2. **The product stands still**; the vendor walks. Front, both diagonals, each side that can be reached, and one view
   from as high as is comfortable.
3. **The whole product is in the frame** on the overview stills (the frame cut the product in 10 of the 17 batch-1 photos tried; the
   owner's sofa "never fit").
4. **Loose things come off:** scatter pillows, throws, price cards, and bedding where the frame is the product.
5. **Half a metre of clear floor** where possible, so a neighbour does not cover a side.
6. **2–3 m away.** The far still (about 3.6 m) agreed worst with the others: 22–28 mm median against 7–20 mm.
7. A side that cannot be shot is said so; it is filled and marked, as today.

---

## 7. What stays impossible

- Real curve depth for a product known only from library photos or video frames. This includes all 17 of batch 1.
- Sides nobody shot: filled, never measured.
- Relief under about 10 mm (piping, shallow seams, bouclé): a normal map from the library, not geometry.
- Thin, shiny, black or glass parts from depth (chrome legs, wire bases): they stay parametric, placed by outline.
- Inner part boundaries of one colour from photos.
- What is one piece and what is two, when the photos and the section allow both.
- Products turned or moved during capture, in the first version.
- Non-LiDAR phones and Android: no route to measured curves has been shown (T5: hull killed, stereo unsettled, one sofa).
- The 0.60 USD target for upholstered products: this plan may lower the cost a little and does not reach it.

---

## 8. Owner's decisions

| # | Decision | Recommendation |
|---|---|---|
| K1 | Send pose, lens data, box and depth with in-app photos (D7 widened). Needs a new consent text and the lawyer. | Yes. Owner and team captures first; vendors after the text is released. |
| K2 | Three captures by you (armchair, sofa, bed) with tape and one straightedge measure each. | Yes, first. Nothing after C1 can be proved without them. |
| K3 | **Conflict with your 20 December decision** ("LiDAR no longer matters, the size is typed in": guided capture and library for every iPhone and Android). This plan makes LiDAR matter again, for curves only. The code still gates the guided capture on LiDAR [C]. | Keep the reach: every phone may shoot. Only a LiDAR capture gets measured curves; any other model of an upholstered product is marked "shape estimated" until C8 decides. Please confirm, because it narrows what that decision promised. |
| K4 | Step 5 is not shipped; measured checks replace it on posed captures. | Yes. |
| K5 | Step 6 (masks) moves before every paid run, with the wider scope of §5.2. | Yes. |
| K6 | Phones without LiDAR and Android: accept photo-only quality for now, or fund C8. | Accept for now. T5 (run since, one sofa): the visual hull is killed; stereo is unsettled, with too few matches on the fabric and a 4–5 % depth bias from the phone's poses. Reopen with a capture shot all round, pose refinement and a licensed multi-view method; that is C8's real content. |
| K7 | A learned monocular depth model for library photos. It is not an image-to-3D generator, but it is a learned shape prior, so rule 1 is yours to interpret. Licences not checked. | Not proposed. Recorded so that nobody adds one quietly. |
| K8 | Uploading a phone-fused cloud of the scene (stage 3 of C2): more of the room leaves the phone. | Decide only if C3 shows the stills are not enough. |
| K9 | Paid arm of C5: 12–15 USD from the existing reserve. | Approve when C5's offline gate passes. |
| K11 | The production-ready test set (40 + 20 products from renoda-veri frames) has no pose or depth, so it cannot test C3–C6. | Keep it for box-like categories and the photo-only route. For armchairs, sofas and beds add a captured set: the three of C0, then about twelve more (four per category) shot by you or the team with tape measures, four of them held out and never tuned on. |
| K10 | 25 December. | Geometry for curved products cannot land. The earliest end-to-end result on the test stack is about five to six working weeks away. |

---

## 9. Limits of this review

- One sofa, one chair cloud and one batch-1 armchair carry the measurements. Every threshold in §4 is to be read on
  the C0 captures before it is trusted.
- The sofa has no clean tape check: my first width figure (2.35 m, equal to the tape) measured to the side wall and is
  withdrawn. Its numbers are repeatability, not accuracy. No curve on it was measured by hand.
- T3 is by eye. T7's offset is explained only by inference. T6 was not run. T5 is one sofa; its dense stereo
  failed its own control and proves nothing; its poses come from a LiDAR phone (tracking without LiDAR may be worse).
- The code trace of the capture path is a sub-agent's; I re-opened the LiDAR gate, the upload copy and the consent
  text, and grepped both photo-model directories and the mobile upload client. The reuse of the test route and of
  `fit/` in C2 and C3 rests on their headers and exports, not on a full read. Production flag values are not in the repo.
- No licence page was read for this document. FLiTo's and TRELLIS's terms are as the owner document states them,
  unverified.
- T2 fits the *wrong* build to the photo, so its camera band is wider than it would be for a correct model. The
  synthetic half does not have that weakness.

## 10. Files

- `tests/PREREG.md` and `tests/PREREG-T5.md`: bars and kill lines, written first. T5: `tests/t5_*.py`, `out/t5/*.json`.
- `tests/*.py`: `t1a_chair_sections`, `t1b_fuse`, `t1b_sections`, `t1b_refine`, `t1b_stills_only`, `t2_camfit`,
  `sam_run`, `t4_sheet`, `t7_pose_outline`, `t7b`.
- `out/*.json` with the numbers; `out/q2_defects.tsv` (the 34 defects, one row each); sheets `out/t1b_sheet.png`, `out/kan_cloud_views.png`, `out/t2_m54_fit.png`,
  `out/sam/sheet_a.jpg`, `out/sam/sheet_b.jpg`, `out/sam_parts/sheet.jpg`, `out/t7_sheet.jpg`. The sheets hold the
  owner's and showroom photos: keep them out of git.
