# OC-11 — AI-directed repair: score gate, judge-directed repair, rebuild from frames

Status: draft spec, 2026-11-16. Not reviewed by an architect, not approved by the owner. Part A is built (uncommitted,
unreviewed; section 11); B, C and D are not.
Branch `feature/object-capture`. Plan: [OC-00-plan.md](OC-00-plan.md) rules 5, 11, 12, 17, 18, 19, 21, 27, 28 and the
OC-11 row. Builds on OC-05 (evidence), OC-07 (repair v2, 07e), OC-08 (judge), OC-10a (photo-model job).

## 1. Why

The owner scanned a real chair on the local test stack (2026-11-16). What happened, as reported to this spec:

- The scan passed the size check and went to `ADMIN_REVIEW` unchanged. Repair v2 chose strategy `none`: three
  boundary loops of 8 to 16 cm, none of them a base or an open back.
- The judge (`judge-v2`) ran 16 s later: score 48; HOLE (major), MELTED_SURFACE (major twice, minor once),
  BLURRY_TEXTURE, BAKED_HIGHLIGHT; advice RESHOOT_SIDE_PASS (BACK), ADD_CLOSEUP (LEG); the note says the back looks
  made up and the rear legs are melted.
- The phone reported no completed pass (43 shots), so the scan carries `CLOSED_SIDE_SUSPECTED` (07e).

The owner's expectation: the AI uses the frames taken during the capture to bring the product out properly; when the
score is low or a part is faulty according to the frames, it is fixed with headless Blender in the ways we specified.
He also chose: **a low score must not go to an admin**; the vendor gets the advice and shoots again.

Today nothing connects the judge's findings to a repair, and nothing rebuilds a wrong part from the frames.

**What this spec can and cannot promise.** A deterministic mesh operation can close an opening and delete a loose
piece. It cannot un-melt a leg, sharpen a texture, remove a baked highlight or replace a surface the reconstruction
made up (OC-00 §7 "Not possible here"). For the owner's chair, parts A and B below would have held the scan back and
told him to shoot the back; they would not have produced a good chair. Only part C (build the model from the frames)
aims at that, and whether it works for an upholstered chair is not measured yet.

## 2. Verified current state (code read 2026-11-16)

### 2.1 What the judge returns

- Shape (`apps/api/src/capture-ai/judge-schema.ts`, `judge-schema-v1`): `score`, `layout`, `detail`, `materials`
  (whole numbers), `flaws[] { code, view, severity }`, `advice[] { code, part }`, `noteTr`. Lists are in
  `packages/scene-schema/src/captureAdvice.ts`: 12 flaw codes, views `front|back|left|right|top|bottom`, severity
  `minor|major`, 8 advice codes, 7 parts.
- **A flaw has no location beyond one of six views and no extent.** The view names follow the file's axes, not the
  product's sides (`judge-prompt.ts`, "How to read the renders"). So a flaw cannot be mapped to a place on the mesh.
- Images per call (`judge-images.ts`): a root gets up to 12 frames + 6 renders; a repair child up to 8 frames + 12
  renders (before and after); at most 20 images, 12 MiB of base64.
- One call, no retry on a bad answer, at most 2 billed attempts (`judge-rules.ts` `JUDGE_MAX_ATTEMPTS`). AUTO caps
  per UTC day: 10 per vendor, 3 per product. A scan over a cap is not judged that day.
- The judge only runs for a root vendor scan (or its repair child) in `ADMIN_REVIEW` that has a live evidence set
  whose uploader still holds a grantable consent (`judgeTarget`, `judgeEvidence`, `uploaderConsentHolds`). A scan
  without frames is never judged.
- A child is judged in one call with its root's renders; the root is then `SUPERSEDED`. The four scores are for the
  child. Root and child are never both scored, so there is no "which is better" today.
- The vendor sees advice and, only while `CAPTURE_JUDGE_BAND_LIMITS` is set, a three-step band
  (`judge-band.ts`, `judge-projection.ts`). The setting is empty by default. Nothing gates on it.
- Noise (`OC-08-results.md`): one call can be 7 points off its median, layout up to 10. Four synthetic cases only.

### 2.2 What the repair can do

- `apps/worker/src/repair/heuristic.ts` `selectStrategyV2`: `cap_back` (only when the scan aligns to the declared
  box and an open back is found), `fill_holes` (simple loops with diameter ≤ 5 cm and ≤ 5 % of the box diagonal,
  plane residual ≤ 2 mm, total new area ≤ 5 % of the surface), `cap_base` (flat floor-level loop).
- Large openings that are not the back are listed in `analysis.unsupported` and skipped
  (`OPEN_FACE_UNSUPPORTED`). OC-07's 07b-2 (open sides, top), 07c (fused surroundings, debris) and 07d (mirroring,
  light) are outlines only.
- `analyse.py` reports loops (centroid, diameter, perimeter, area, plane residual) and a component **count**; it
  does not list components. There is no operation that removes a loose piece.
- Gate `assertRepairQualityV2`: topology not worse, source surface kept, bounds toward the declared size, added area
  within the panels' allowance, boundary reduced. Measured on analyses before and after, never on what the repair
  says about itself.
- The closed-side flag (`repair/closed-side.ts`) repairs nothing. Its file signals need a mesh with **zero** boundary
  edges, so on a scan with openings only the phone's fact can raise it, and then the side is unknown.
- The worker cannot call Claude; Claude calls run only in the API (OC-00 §9). The API already hands jobs to the
  worker for photo-model runs (`photo_model_runs.worker_*` columns).
- With `BLENDER_MODE=off` the checkpoint is skipped (`SKIPPED_BLENDER_UNAVAILABLE`): no analysis, no renders, no
  repair, and therefore no judgement (the judge needs the `before` manifest).

### 2.3 Evidence per scan

- Phone (`apps/mobile/modules/capabilities/ios/ObjectCaptureEvidence.swift`): the capture's images are cut into
  **10** equal runs in capture order; from each run the sharpest of 8 candidates (Laplacian variance at 320 px) is
  kept, at most 1600 px on the long side, JPEG q0.9, ≤ 2 MiB. So a scan yields **at most 10 frames**, spread over
  time, chosen for sharpness, **not for viewpoint**.
- Server (`capture-evidence/evidence-frames.ts`): re-encoded to at most **1280 px**, q85, EXIF removed. A set holds
  at most 12 frames. Stored per frame: width, height, bytes, sha256. Purpose `SCAN_FRAMES`, `slots = []`.
- **No camera pose, direction or order-in-orbit is recorded or sent.** `captureFacts`
  (`apps/mobile/src/objectCapture/captureFacts.ts`) carries only: a pass completed or not, shots taken, passes begun
  and completed. Nothing in the native module asks `PhotogrammetrySession` for poses.
- Retention: deleted when the model is approved, or after 30 days; a withdrawn consent ends the set at once. Every
  step below must therefore run before approval, and a held scan loses its frames after 30 days.
- The evidence upload follows the model upload and may arrive minutes later, or never (no consent, retries for up to
  7 days on the phone).

### 2.4 What the photo-model builder needs

- A `PRODUCT_PHOTOS` evidence set of the product (2048 px, each photo with a slot), holding at least `FRONT`, one
  diagonal and `SIDE` (`CAPTURE_PHOTO_REQUIRED`); the declared size; the uploader's and the starter's consent at
  text version 2; a vendor named in `PHOTO_MODEL_VENDOR_IDS`; `PHOTO_MODEL_ENABLED`
  (`apps/api/src/photo-model/photo-model.service.ts` `start`).
- The run is started by the vendor, shows versions to the vendor, and a version becomes an asset
  (`TIER3_PHOTO_MODEL`, `ADMIN_REVIEW`) only when the vendor accepts it. The judge does not rank versions (rule 21).
- **The scan is already used as a measurement.** `start` records the product's newest root scan
  (`scan_asset_id`, whatever its status); the worker measures it from the raw file
  (`apps/worker/src/photo-model/scan-source.ts`, `scan-measure.ts`: yaw-free size comparison, feet, floor contacts,
  slices) and the frame layer (`apps/api/src/photo-model/frame.ts`) places bars on those landmarks. Rule 18's first
  half is built inside OC-10a.
- **The builder is TypeScript, not Blender**: `@keyif/photo-model` `buildPhotoModelGlb` over
  `packages/scene-engine/src/blueprint`. Blender only renders the result.
- Vocabulary (`blueprint/contracts.ts`): axis-aligned boxes (edge bevel ≤ 8 cm), cylinders and square bars in any
  direction with a taper, door and drawer grids with handles and recesses, rings (torus arcs, also oval), flat round
  or oval panels filled solid (with a dome), with cords or woven.
- Measured cost (OC-10a part 0, Opus 5.5): a first model 0.11 to 0.31 USD without a frame layer, 0.7 to 1.0 with
  one; a correction round 0.46 to 0.66. Worst case of one call 1.04 USD.

### 2.5 Where the documents and the code disagree

1. `OC-08-capture-ai.md` (line 682) and `OC-08-results.md` say the judged views are rendered at 512 px in
   production. The code renders 256 px: `renderManifestSchema` fixes `width` and `height` to the literal 256
   (`repair/contracts.ts`), `renderManifest` writes 256 (`pipeline.ts`), `renderScan` passes no size and `render.py`
   defaults to 256.
2. OC-00 rule 11 ("an AI judgement never rejects a model; it stays with an admin"), `OC-08-results.md` ("never an
   automatic threshold") and the comment in `judge-band.ts` ("a band never decides anything") contradict the owner's
   new choice. Part A needs a new plan rule that replaces rule 11's second half.
3. The OC-11 row of OC-00 lists "rings, woven panels" and "a poor scan used as a measurement" as work to do. Rings,
   cords and woven round panels exist (`contracts.ts`, "added … (OC-11)"), and the scan measurement and the frame
   layer are built (2.4). What is still missing is listed in part C.
4. OC-00 rule 27 says the phone sends "if iOS gives them, the camera directions". `captureFacts` has none.
5. OC-00 §9 is stale in two lines: the phone no longer deletes all frames, and a partial scan does reach repair
   (`partialScanChild`). OC-00 §3 and several texts say "8 to 12 frames"; the phone keeps at most 10.
6. The read-only fixture `~/.claude/jobs/68d19766/tmp/owner-scan/` is the **2026-11-15** hallway chair
   (`OC-07-eval.md` "Case 2026-11-15"): a closed mesh with 0 boundary edges and no loops, with **no frames** and no
   judgement. It is not the 2026-11-16 scan of section 1 (three loops, score 48). See 8.3.
7. The brief for this spec names a per-product ceiling of 3 USD on the test stack. The code's default
   `PHOTO_MODEL_PRODUCT_BUDGET_USD` is 6 and OC-00 rule 26 names a capture ceiling of 5 USD there. The test stack's
   settings are outside this worktree and were not read; the cost section uses 3 USD as given.

## 3. Design

Four parts, each behind its own setting and shippable alone. Recommended order: **A, B, C0 (a measurement), C, D**.
A is the owner's explicit choice and needs no new model call. B is small but helps only locally damaged scans. C is
the only part that can turn a poor scan into a good model, and it must be measured before it is wired in.

### Part A — Score gate (a low-judged scan is held back from the admin queue)

**Decision: no new asset status.** `AssetStatus` (`PENDING … ADMIN_REVIEW, VALIDATED, REJECTED, FAILED`) is read by
the worker, the API, three clients and the OpenAPI schema; the judge itself needs `ADMIN_REVIEW` to run and an
admin's approval claims rows in `ADMIN_REVIEW`. A held scan therefore stays `ADMIN_REVIEW` and gets a **hold**, a
row in a new table keyed by the lineage's root scan. The admin's default list leaves held lineages out.

| Option | Gain | Cost |
| --- | --- | --- |
| Hold row beside `ADMIN_REVIEW` (chosen) | Worker and enum untouched; pulling in = ending the hold; rollback = switch off | Every reader of "in review" must know the hold (admin list, vendor projections, phone) |
| New status `NEEDS_RESHOOT` | The state is in one column | Enum migration, every `switch` in worker, API, web, phone; the judge and approve rules must accept two statuses; rollback needs a data migration |
| `REJECTED` with a reason | Nothing new | It is a rejection by AI, which rule 11 forbade; an admin cannot approve it without a new path; the vendor reads "rejected" |

**The rule (`gate-v1`, a pure function in `capture-ai/review-gate.ts`).** Input: the newest DONE judgement of the
lineage. Structural flaws are `HOLE`, `MISSING_PART`, `MELTED_SURFACE`, `SURROUNDINGS_FUSED`, `OPEN_BACK_VISIBLE`,
`WRONG_PROPORTION`.

- `score < 43` and at least one major structural flaw: **hold**.
- `score` 43 to 56 and at least one major structural flaw: ask for one **confirming judgement** (a second row,
  trigger `CONFIRM`, same inputs). Hold when the mean of the two scores is under 50 and the second also names a
  major structural flaw; otherwise open.
- Anything else: **open** (goes to the admin as today).

Why this shape: the judge's own prompt defines "below 50" as not usable; one call is up to 7 points off its median
(2.1), so a single call near the line is not trusted; a low score caused only by texture or light (blur, baked
highlight) is not held, because a new shoot in the same shop will rarely change it. The owner's chair (48, major
HOLE and MELTED_SURFACE) gets a confirming call and is held if that call agrees. 50 and the band 43 to 56 are a
conservative start, not a calibration: the 50 scans owed by rule 11 are not there.

**Never blocking.** The gate has three answers for the admin list: `OPEN`, `WAITING`, `HELD`.

- `HELD` only from a stored hold row.
- `WAITING` only while all of these are true: the gate is on, the judge's gate is `ON`, the scan is a root vendor
  scan whose uploader holds the consent (so frames are expected), no judgement of the lineage is terminal, and the
  scan reached `ADMIN_REVIEW` less than 15 minutes ago (or a judgement row is claimed and not older than its lease).
- Everything else is `OPEN`: judge off, budget at a ceiling, daily cap reached, no frames, no consent, judgement
  FAILED or SKIPPED, Blender off, 15 minutes over. An unjudged scan reaches the admin with the existing "not judged"
  state. A cap or an outage can therefore let a poor scan through; it can never strand a scan.

**Modes** (`CAPTURE_REVIEW_GATE=off|shadow|on`, default `off`). In `shadow` the hold row is written with
`mode = SHADOW`, nothing is hidden and nothing changes for the vendor; the admin detail shows "would have been
held". In `on` the row hides the lineage and the vendor is told.

**What the vendor sees** (web model page, phone status screen): in place of "waiting for our team", the hold
sentence (7.1), the judge's advice as today, and a "shoot again" button that opens the scan for the same product. A
new scan is a new root; the held one stays held and is shown as an earlier attempt. While `WAITING`, the existing
"being checked, you need not wait" state is shown.

**What the admin sees:** the default list shows `OPEN` only. Two more filters: "Held by the AI check" (count in the
tab) and "Being checked". A held scan's detail page is the normal review page plus the rule's inputs (both scores,
the flaws that counted, the rule version). **Pull in:** `POST /admin/assets/:id/release-hold` ends the hold with an
audit row; the scan is then an ordinary review item. Approving or rejecting a held scan directly from its detail
page is also allowed and ends the hold in the same transaction.

**Vendor objection.** Not in the first version (owner's choice: a low score does not go to an admin). The risk is a
false hold nobody looks at; question Q2 offers a "send to the team anyway" button, once per product.

**How the threshold is measured before it is trusted.**

1. Shadow in every environment first; on the test stack the owner may switch to `on` at once (Q1).
2. For every shadow hold an admin decides the scan as usual. Recorded per hold: approved or rejected, and the two
   scores. The admin costs page gets one line: holds, of which approved.
3. Trust rule: `on` in production only after at least 30 judged scans with an admin decision, of which at least 8
   shadow holds, with **no** approved scan among the holds. One approved hold: raise nothing, lower the line by 5
   and count again. The opposite error (rejected scans the gate let through) is reported but does not block: those
   are today's behaviour.
4. After `on`, an admin still reviews a sample: every fifth hold is shown in the default list marked "sample"
   (`sampled = true` on the hold row) until 50 holds are decided.

### Part B — Judge-directed repair with deterministic operations

**The problem with "the judge names the fault's place".** A flaw is a code and one of six small orthographic views
whose names do not match the product's sides (2.1). A model cannot give usable coordinates from that, and asking it
for coordinates would be asking it to invent them. But the worker already **measures** every opening and every
loose piece. What it lacks is permission: is this opening a fault, or is it the product (a gap between slats, a
handle cut-out, an open shelf)? The frames answer exactly that.

**So the direction is reversed: code proposes, the model permits, code executes.**

1. **Candidates (worker, at the checkpoint, analysis v3).** `analyse.py` additionally lists
   - `HOLE` candidates: simple loops that v2 leaves alone, with diameter ≤ 25 cm and ≤ 20 % of the box diagonal;
   - `PIECE` candidates: connected components other than the largest, each with ≤ 5 % of the total area;
   - at most 8 candidates, largest first; the rest are counted and left alone.
   For each candidate the worker renders one 512 px picture from a camera on the candidate's own normal (for a
   piece: from the nearest of the six directions), with the candidate outlined and its number drawn, and stores it
   in the review bucket beside the `before` set.
2. **Strategy call (API, one per root scan and analysis hash).** A runner built like the judge's
   (`capture-ai/capture-strategy.*`) sends the frames (up to 10), the six `before` renders and the candidate
   pictures, and gets a closed answer: per candidate id `{ verdict: CLOSE | REMOVE | KEEP | UNSURE,
   photo: <number of the reference photo that shows this place> | null }`. No free text, no coordinates, no new
   candidates. `CLOSE` is valid only for a hole, `REMOVE` only for a piece.
3. **Directives (API, pure function).** A candidate becomes a directive only when the verdict is `CLOSE` or
   `REMOVE` **and** `photo` is not null. A place no frame shows is never touched (rule 19). A hole on a side the
   closed-side record names is refused too (`ON_SUSPECT_SIDE`): closing a hole in a made-up surface decorates it.
4. **Repair (worker, `repair-asset` with `algorithmVersion: 'directed-v1'`).** The job carries the directives. It
   first applies v2's own operations, then:
   - `fill_hole`: closes the named loop with a triangulated patch refined to the neighbouring edge length and
     relaxed once, so that a curved surface is not closed with a flat lid; plane residual up to 15 % of the
     diameter is accepted. The patch takes one flat colour sampled from the faces around it (`neighbour_colour`,
     as the back panel does). No texture is synthesised.
   - `remove_piece`: deletes the named component.
   New faces are recorded per directive (count, area); the asset is marked as holding guessed faces, as a capped
   back is today.
5. **Gate v3** (`assertRepairQualityDirected`): v2's rules, with two changes. Removing a named piece may lower the
   triangle count and the area by exactly that piece's (measured before). Each fill may add at most 1.3 × the
   loop's area. In addition: the bounds change by no more than 1 cm unless a removed piece defined them; no
   directive may be half done (the loop is gone, or the child is rejected).
6. **Scoring the child against the same frames.** The child is judged as today (before and after in one call). The
   judge's answer gets one more closed field for a child, `repairEffect: BETTER | SAME | WORSE` (prompt `judge-v3`,
   schema `judge-schema-v2`). A pairwise answer inside one call is used instead of comparing two absolute scores
   from two calls, because the score's noise (±7) is larger than what a closed hole is worth.
   - `BETTER` or `SAME`: the child goes forward (it is what the vendor and the admin see first, rule 28 a).
   - `WORSE`, or the child fails gate v3: the root goes forward, the child is kept as rejected with the reason.
   Part A's gate then applies to whichever went forward.

**Order of calls.** The strategy call runs **before** the first judgement when candidates exist, so a scan costs one
strategy call and one child judgement, not a root judgement, a strategy call and a child judgement. The judge
already waits for a processing child (up to 20 minutes). A scan without candidates makes no strategy call.

**What B fixes and what it does not.**

| Finding | B |
| --- | --- |
| Opening up to 25 cm on a side the frames show closed | closed, flat colour, marked as guessed |
| Loose fragment near the model | removed |
| Open back, open base, small flat holes | as v2 today |
| Open side or top larger than 25 cm | not here (07b-2) |
| Floor or wall fused to the model | no: it is connected to the product (07c) |
| Melted legs, edges, handles | **no**. Geometry is wrong, not missing |
| Side made up by the reconstruction | **no**. Flagged (07e), never repaired |
| Blurred texture, baked highlight or shadow, colour cast | **no** (OC-00 §7; 07d is undesigned) |

On the owner's chair of section 1, B would at best close the three openings, and only where a frame shows that
place; the note says the hole is on the back, which was not shot, so the likely result is "no directive" and the
scan is held by A with the same advice. B is worth building for scans that are good except for local damage; it is
not the answer to that chair.

### Part C0 — Measurement before part C (no product code)

A read-only run with the existing spike tooling (`apps/api/test/live/capture/`, `apps/worker/src/photo-model/cli.ts`)
on the owner's real scans, at most 5 USD:

1. Take the kept frames of at least 5 real scans (8.3). Classify each frame into a photo slot with the pre-check's
   classifier (`precheck-schema.ts` `photoSlots`). Record: does the set hold FRONT, a diagonal and SIDE?
2. Build a first model from those frames with the scan as measurement. Record the code checks, and the owner looks
   at each beside the scan and says which he would publish.
3. Repeat for the same products with real product photos (2048 px, shot for the purpose).

C is wired in only for what this run supports. If scan frames fail the slot rule or give visibly worse models than
product photos, C asks the vendor for the missing photos instead of using the frames alone.

### Part C — Rebuild from frames (the hybrid of rule 18)

What rule 18 asks is mostly present (2.4). Missing are the link from a held scan, the frames as input, and the
builder's reach.

**C1 — From a held scan to a build (small).** When a scan is held by A, or the judge advises `USE_PHOTO_ROUTE`, the
vendor's screen offers "build the model from photos" for that product. It opens the existing photo-model page; the
run takes the held scan as its measurement (already so: the newest root scan, whatever its status). No new model
call. Works today for vendors who then upload product photos.

**C2 — The scan's frames as the photo set (after C0).** A derived `PRODUCT_PHOTOS` set is made from the scan's
frames: one cheap classification call names each frame's slot; frames are copied (not moved) into a new set of the
product with those slots and the same uploader and consent version. The photo-model code stays as it is: it sees a
normal photo set. If a required slot is missing, the vendor is told which view to add, and the added photos join
the same set (the existing "photos added" round). Limits to state plainly:

- Frames are 1280 px, not 2048: a fabric swatch cut from them is coarser. The check on texture scale against the
  swatch (rule 19) may fail more often; a failed check falls back to a plain colour, never to a made-up pattern.
- Frames are taken close, from above, mid-orbit. A straight front photo is unlikely, so the rectified front picture
  (`frontPhoto`) will usually be refused by `PHOTO_NOT_FRONTAL`; doors and drawers then carry no photo.
- Frames are picked for sharpness in time order (2.3). On a full orbit ten of them probably cover front, diagonals
  and a side; on a scan that never went behind there is no back; nothing guarantees any view. **Picking by
  viewpoint needs camera poses**, which the phone does not record. `PhotogrammetrySession` can return the poses of
  its input images after reconstruction on recent iOS; that is not used and not verified on a device. A device
  spike (half a day) decides whether the phone can pick frames by direction (front, ±45°, 90°, back, one from
  above) and send each frame's direction, which would also replace the classification call.

**C3 — Which model goes forward.** The built model follows OC-10a unchanged: the vendor accepts a version, it
becomes a `TIER3_PHOTO_MODEL` asset in `ADMIN_REVIEW`. The held scan stays held. So "the best one goes forward" is
decided by the vendor's acceptance and the code checks (rule 21), and by the admin, who sees on the photo model's
review page that a held scan of the same product exists, with a link. **An automatic choice by the judge between a
scan and a built model is not in this version**: the judge's prompt and renders are made for scans, its scores do
not rank built versions (rule 21, chair v5 to v7), and a clean but generic built model against a faithful but
damaged scan is exactly the comparison nobody has measured. What it would need is in section 10.

**What the vocabulary lacks for typical products** (checked against `blueprint/contracts.ts`):

| Missing | Products that need it | Note |
| --- | --- | --- |
| A box that leans (rotation about one axis) | reclined backrest, slanted seat, lectern top, slanted shelf | boxes are `min`/`max` only |
| Curved band: a slab bent along an arc | curved backrest, tub chair, round apron of a table, curved headboard | a ring is a tube, not a slab |
| Rectangular cords, woven and **perforated** panels | cane doors, rattan sides, slatted or punched metal fronts | panels are round or oval; no perforated fill |
| Rounded volumes: crowned rectangular cushion, capsule, ellipsoid | sofa and chair cushions, arm rolls, poufs, bolsters | a dome exists only on a round solid panel; bevel ≤ 8 cm |
| Profiles: a leg with more than one taper, an outline extruded | turned legs, shaped table tops, arched headboards | cylinders have one taper |

Each addition is a primitive in `scene-engine/blueprint`, its description in `draft.ts`, and its checks in
`packages/photo-model/src/checks` (no part through another, supported, inside the box) before the model may use it.
Proposed first: the leaning box and the curved band, because the owner's test products are chairs (Q7).

### Part D — Per-part repair (keep the scanned seat, rebuild the melted legs)

**Assessment: feasible for one narrow class, not now.**

The class: a product that stands on separate legs under a roughly horizontal underside (chairs, tables, sofas and
cabinets on legs). For it most pieces exist: `scan-measure.ts` already finds the feet and the slices under the
seat; the frame layer already places bars on those landmarks from the photos; cylinders are in the vocabulary.

What is missing:

1. A cut: remove the scan's geometry below the underside plane and close the cut (a planar bisect with a cap;
   deterministic, with a guard that the cut crosses only leg-sized patches).
2. A merge: built legs and scanned body in one GLB, with a join check (each leg ends on the body, none passes
   through it) and a material for the legs chosen from the frames, a plain colour or preset.
3. A decision per leg from the frames: built only when a frame shows that leg. On a scan that never went behind,
   the rear legs are in no frame. Mirroring the front legs to the back is a symmetry code would add (rule 19): it
   is allowed only when a frame shows the rear legs are like the front ones, otherwise the model is refused for
   publication and the vendor is asked for the missing side.
4. A measurement that the mixed model is better than both the scan and a fully built model, on real products.

Outside this class (melted handles, melted edges, a made-up back) there is no reliable way to say where the part
ends on the mesh; that needs segmentation, which this stack does not have and Claude cannot give in coordinates.

D reuses B's job and gate and C's frame layer, so it comes after both and after C0.

## 4. Owner rule 19 — no invented detail

Every part of a model must trace back to a frame, the scan or the stated size, and every layer is checked
automatically before its output is used.

| Part | What is added to a model | Traced to | Automatic check before use | Refused |
| --- | --- | --- | --- | --- |
| A | nothing | — | the rule is a pure function of stored judgements; fail-open | — |
| B `fill_hole` | a patch over a measured opening | the scan's own boundary (shape), the frame the model cited (that the place is closed), neighbouring faces (colour) | candidate guards; `photo` not null; not on a suspected side; gate v3; child judged with before and after | a hole no frame shows; a hole on a suspected side; a patch over 1.3 × the loop's area; a child the judge calls WORSE |
| B `remove_piece` | nothing (removal) | the scan (a separate component), the frames (it is not the product) | ≤ 5 % of area, never the largest; gate v3 | a piece that is connected; a piece that defines the product's size unless named |
| C2 | a built model | frames (parts, colours, swatches), the scan (size, feet, slices), the declared size | OC-10a's checks unchanged: size against the scan, frame paths, parts not through each other, texture against the swatch | a frame set without the required views; a swatch that fails its check (plain colour instead); a front picture from a slanted photo |
| C vocabulary | new kinds of part | the photos, as every part | each primitive ships with its geometry checks; none is offered to the model before | — |
| D | built legs under a scanned body | frames (each leg seen), the scan (foot positions), the size | cut guard, join check, per-leg "seen in a frame" | a leg no frame shows; mirrored legs without a frame showing them |

A guessed face (B's patches, as v2's panels) is marked on the asset and named to the admin. Nothing in this spec
synthesises a texture, a pattern or a surface that was not seen; where that would be needed, the answer is a new
shoot (A) or a built part in a plain colour.

## 5. Consent and privacy

Read: `packages/legal/documents/object_capture/{tr,en}/v1.md`, `v2.md`; `apps/api/src/users/consent.ts`
(`OBJECT_CAPTURE_PURPOSE_VERSION = { SCAN_FRAMES: 1, PRODUCT_PHOTOS: 2 }`).

- **A** uses only the judgement. Covered by version 1 ("to check the model against the photos… and to advise you").
- **B** sends the scan frames to Claude to decide a repair. Covered by version 1 ("to repair errors in the model";
  "Claude… writes how the model could be fixed") and by version 2 ("check it and repair faults in it"). The
  candidate pictures are renders of the model, not photos. The answer is closed codes and numbers only, so nothing
  personal can be stored from it.
- **C1** uses product photos as today (version 2).
- **C2 is not covered by the current version 2 draft.** The text ties each kind of photo to one use. These
  sentences would have to change, in both languages:
  1. Opening paragraph, EN: "The scan photos are used to compare the model with the product itself and to repair it
     when needed. The product photos are used to build the product's 3D model." TR: "Tarama fotoğraflarıyla model
     ürünün kendisiyle karşılaştırılır ve gerekirse onarılır. Ürün fotoğraflarından ise ürünün 3B modeli kurulur."
     It must say that the scan photos may also be used to build the model when the scan itself is not good enough.
  2. "Why", first line, EN: "to build the product's 3D model from the product photos…" TR: "ürün fotoğraflarından
     ürünün 3B modelini kurmak…" → from the product photos or the scan photos.
  3. "Pieces that pass from a photo into the model", EN: "in a model built from product photos, small pieces of
     surface taken from your photos…" TR: "ürün fotoğraflarından kurulan modelde…" → also scan photos. This is the
     material one: a piece of a scan photo would become public with the model.
  4. "Building the model with AI", EN: "your product photos, the sizes you entered… are sent to… Claude." TR: "ürün
     fotoğrafların, girdiğin ölçüler…" → also the scan photos.
  5. "How long it is kept": "model attempts… are deleted together with the product photos they were built from" →
     or the scan photos they were built from.
  Because of sentence 3 this is a material change. The lawyer has version 2 now; either the draft is amended before
  it is released (as rule 25 did for the leave check) or C2 waits for a version 3 (Q6). In code, building from scan
  frames needs its own purpose key with the version that holds the amended text; a set uploaded under an earlier
  grant is never used for building.
- **D** places built parts in a repaired scan with a colour read from scan photos. "Repair" covers the act; if a
  swatch (a piece of a photo) is ever used on such a part, sentence 3 applies.
- Unchanged for all parts: private storage, EXIF removed, 30 days or approval, withdrawal ends the set at once; the
  uploader's grant is re-checked at every use (`uploaderConsentHolds`). Both texts are drafts and cannot be granted
  in production, so every part that reads frames is dark there until a text is released, exactly as the judge is.
- New prompts keep the judge's rule: nothing about people, faces, signs or the premises in any answer.

## 6. Cost per scan

Prices from `apps/api/src/ai/ai-pricing.ts` (Opus 5.5: 4 USD per million input tokens, 20 per million output; Haiku
5.5: 0.10 and 0.50). A 1280 px frame is about 1,600 input tokens, a 512 px render about 350, a 256 px render about
90 (width × height ÷ 750; estimates, to be replaced by the ledger). Measured today: one judgement 0.10 to 0.15 USD.

| Part | Calls per scan | Tokens, roughly | USD per scan |
| --- | --- | --- | --- |
| Today | 1 judgement | 24 k in, 1.5 k out | 0.10 to 0.15 |
| A | +0; +1 confirming judgement only when the score is 43 to 56 with a major structural flaw | as a judgement | +0, or +0.10 to 0.15 |
| B, scan with candidates | 1 strategy call (10 frames, 6 renders, ≤ 8 candidate pictures) + 1 child judgement in place of the root's | 22 k in, 0.5 k out; child 18 k in, 1.5 k out | 0.10 + 0.10 = about 0.20, so +0.05 to 0.10 over today |
| B, scan without candidates | none | — | +0 |
| C1 | none new; the photo-model run as today | — | first model 0.11 to 0.31, with a frame layer 0.7 to 1.0 |
| C2 | +1 classification call on Haiku (10 frames) | 17 k in, 0.3 k out | +0.002 |
| D | 1 frame-layer call | as OC-10a's frame | about 0.5 to 0.6 |

No generative image-to-3D service is used anywhere: Claude calls and deterministic code only (rule 1).

**Ledgers and caps.** Every call goes through `AiClient` and is written to `ai_calls` with an operation id
(`gate-<judgement id>` for a confirming call, `plan-<plan id>` for a strategy call), under the capture sub-budget
and the vendor's monthly ceiling, as the judge.

- Strategy calls: one per root scan and analysis hash, ever; they count toward the judge's daily caps (10 per
  vendor, 3 per product).
- Confirming judgements: one per lineage, ever.
- C and D count toward the product's photo-model ceiling (3 USD on the test stack as given; 6 by default) and the
  build sub-budget.
- **At a cap:** A answers `OPEN` (the scan goes to the admin unjudged or with one judgement); B makes no strategy
  call, and v2's own repair and the root judgement proceed as today; C shows the existing "waits for budget" state
  of the photo-model run. Nothing is stranded and nothing is retried in a loop.
- Trial cap: 50 USD, 23.72 used, 26.28 left. Proposed spend for this spec's measurements: A 0 (shadow), B about 3
  USD (fixtures and ten real scans), C0 at most 5 USD. About 8 USD in total (Q8).

## 7. Data model, queues, API, UI

All migrations are additive; each rollback is the listed `DROP`. No migration is run by this spec.

### Part A

- Table `capture_review_holds`: `id`, `root_asset_id` (unique, FK `assets_3d`, cascade), `judgement_id` and
  `confirm_judgement_id` (FK `capture_judgements`, set null), `rule_version` text, `mode` text CHECK
  (`SHADOW`, `ENFORCED`), `sampled` boolean, `created_at`, `released_at`, `released_by_id` (FK users, set null),
  `release_reason` text CHECK (`ADMIN_PULLED_IN`, `ADMIN_DECIDED`, `VENDOR_ASKED`). Rollback: `DROP TABLE`.
- `CaptureJudgementTrigger` gets `CONFIRM`. Rollback: delete rows with that trigger, then recreate the enum without
  it (the migration's `down.sql` does both).
- Settings: `CAPTURE_REVIEW_GATE` (`off`), `CAPTURE_REVIEW_GATE_SCORE` (50), `CAPTURE_REVIEW_GATE_WAIT_MINUTES` (15).
- No queue. The judge's runner writes the hold in the transaction that stores a judgement, and enrols the
  confirming row.
- API: `GET /admin/assets` gets `queue=open|held|waiting` (default `open`); `POST /admin/assets/:id/release-hold`;
  approve and reject end a hold. The vendor's `aiReview` gets `hold: { reason: 'LOW_SCORE' }` when held in mode
  `ENFORCED`, rebuilt from a code list like everything else in that projection. OpenAPI and `api-client` follow.
- Web admin: two filters with counts, the hold box on the detail page, the "pull in" button, the "sample" mark.
  Web vendor (`VendorModelPage`), phone (`StatusScreen`, `AdviceCard`): the hold sentence, the advice, "shoot again".

### Part B

- `analysisReportV3Schema` (`repair/contracts.ts`): v2 plus `candidates[] { id, kind, loopId | componentId, area,
  diameter, centroid, normal, facing }` and the candidate pictures' manifest. v1 and v2 stay frozen.
- Table `capture_repair_plans`: `id`, `root_asset_id` (FK, cascade), `evidence_id` (FK, set null), `analysis_hash`,
  unique (`root_asset_id`, `analysis_hash`), `status` (`PENDING`, `RUNNING`, `DONE`, `SKIPPED`, `FAILED`),
  `skip_reason`, `failure_code`, `prompt_version`, `inputs_hash`, `operation_id`, `attempts`, lease columns as
  `capture_judgements`, `answers` jsonb, `directives` jsonb, `model`, `ai_call_id`, timestamps. Rollback: `DROP`.
- `capture_judgements.repair_effect` text NULL CHECK (`BETTER`, `SAME`, `WORSE`). Rollback: `DROP COLUMN`.
- Jobs (`@keyif/jobs`): `RepairAssetJob.algorithmVersion` gets `directed-v1` and an optional `directives` array
  (closed shape, validated on both sides). The API enqueues it (as it enqueues photo-model jobs); for a scan with
  candidates the worker creates the child but leaves the enqueue to the plan's runner, with a reconciliation after
  10 minutes that falls back to v2's own operations if no plan arrived (so a dead API never loses v2's repair).
- AI: the strategy call uses the feature `capture-judge` (same model, ceilings and lease), told apart in the ledger
  by its operation id prefix. A feature of its own would give it a separate line on the costs page at the price of a
  new token cap, model setting and lease scope; not worth it until its spend is known.
- Settings: `CAPTURE_DIRECTED_REPAIR_ENABLED` (`false`); it needs `SCAN_REPAIR_VERSION=v2` and the judge on.
- Admin detail: the candidates with their pictures, each verdict, each directive or the reason it was refused, the
  guessed faces, the judge's `repairEffect`. Vendor: one sentence when a directed child went forward (7.1).

### Part C

- C1: no table. Vendor web and phone get the offer on a held scan; it links to the existing photo-model page.
- C2: no new table. `capture_evidence` gets `derived_from_id` (FK to itself, set null) so that a derived set ends
  with its source (the sweep treats a derived set whose source is gone as due). Rollback: `DROP COLUMN`. One route:
  `POST /vendor/products/:id/photo-set/from-scan` (makes the derived set, returns the missing slots). Consent
  purpose key `SCAN_FRAMES_BUILD` in `consent.ts`. Setting `PHOTO_MODEL_FROM_SCAN_ENABLED` (`false`).
- Vocabulary: `BLUEPRINT_SCHEMA_VERSION` stays 1 with new optional arrays defaulting to empty (as rings and panels
  were added), so stored blueprints keep their meaning.
- Phone (only if the device spike supports it): frame selection by direction, and each frame's direction in the
  evidence upload (a new optional field; an old server ignores it).

### 7.1 New vendor-facing sentences (drafts; none may be shown before the owner has read it)

Polite plural, as the advice sentences (rule 25 c).

As built (part A, 2026-11-16): web keys `vendorModel.hold.title`, `.body`, `.reshoot`, `.earlier`; phone keys
`objectCapture.hold.title`, `.body`, `.reshoot`; texts exactly as below. Held back behind
`CAPTURE_HOLD_SENTENCES_RELEASED` (web `apps/web/src/lib/unreadSentences.ts`, phone
`apps/mobile/src/objectCapture/unreadSentences.ts`) until the owner read and approved them on 2026-11-16 (OC-00 rule 31);
both constants are now `true` and the built sentences are shown to vendors. `captureHold.released` and
`captureHold.askTeam` were not built.

| Key (proposed; as built) | Part | Turkish | English |
| --- | --- | --- | --- |
| `captureHold.title`; web `vendorModel.hold.title`, phone `objectCapture.hold.title` (built; read and released 2026-11-16) | A | Bu tarama ekibimize gönderilmedi | This scan was not sent to our team |
| `captureHold.body`; web `vendorModel.hold.body`, phone `objectCapture.hold.body` (built; read and released 2026-11-16) | A | Model ürününüze yeterince benzemedi. Aşağıdaki önerilere göre yeniden çekerseniz daha iyi bir model çıkar. | The model did not come out close enough to your product. If you shoot again following the advice below, you will get a better model. |
| `captureHold.reshoot`; web `vendorModel.hold.reshoot`, phone `objectCapture.hold.reshoot` (built; read and released 2026-11-16) | A | Yeniden çekin | Shoot again |
| `captureHold.earlier`; web `vendorModel.hold.earlier` (built; read and released 2026-11-16) | A | Önceki çekim (ekibimize gönderilmedi) | Earlier shoot (not sent to our team) |
| `captureHold.released` (not built) | A | Ekibimiz bu taramayı incelemeye aldı. | Our team has taken this scan into review. |
| `captureHold.askTeam` (not built; Q2 a) | A, only if Q2 says yes | Yine de ekibimize gönderin | Send it to our team anyway |
| `captureRepair.directed` | B | Taramanızdaki bazı açıklıklar otomatik olarak kapatıldı. Kapatılan yüzeyler tahminidir. | Some openings in your scan were closed automatically. The closed surfaces are a guess. |
| `captureHold.buildOffer` | C1 | Bu ürün taramayla iyi çıkmadı. İsterseniz modeli fotoğraflardan kuralım. | This product did not come out well as a scan. If you like, we can build the model from photos. |
| `captureHold.buildButton` | C1 | Fotoğraflardan kurun | Build from photos |
| `photoSet.fromScan.offer` | C2 | Tarama sırasında çekilen fotoğrafları ve girdiğiniz ölçüleri kullanarak modeli kurabiliriz. | We can build the model from the photos taken during the scan and the sizes you entered. |
| `photoSet.fromScan.missing` | C2 | Bunun için bir görünüm eksik: {{view}}. Lütfen bu açıdan bir fotoğraf ekleyin. | One view is missing for this: {{view}}. Please add a photo from that angle. |
| `photoSet.fromScan.consent` | C2 | Tarama fotoğraflarınızdan model kurabilmemiz için onay metninin yeni sürümünü kabul etmeniz gerekir. | To build a model from your scan photos, you need to accept the new version of the consent text. |

Admin lines (also for the owner's reading, as in rule 29): "AI kontrolünde tutulanlar" / "Held by the AI check";
"Kontrol ediliyor" / "Being checked"; "İncelemeye al" / "Pull into review"; "Örnek" / "Sample"; "Tutulurdu
(izleme modu)" / "Would have been held (watch mode)"; "Tahmini yüzey" / "Guessed surface"; "Bu ürünün tutulan bir
taraması var" / "This product has a held scan".

Admin lines as built for part A (web `admin.models.*`; not read by the owner yet; admins only, so not held back):
`queues.label` "İnceleme listesi" / "Review list"; `queues.open` "İncelemede" / "In review"; `queues.held` "AI
kontrolünde tutulanlar" / "Held by the AI check"; `queues.waiting` "Kontrol ediliyor" / "Being checked";
`hold.state.HELD` "AI kontrolünde tutuluyor" / "Held by the AI check"; `hold.state.WATCH` "Tutulurdu (izleme modu)" /
"Would have been held (watch mode)"; `hold.state.RELEASED` "AI kontrolünde tutulmuştu" / "Was held by the AI check";
`hold.state.INACTIVE` "Tutuldu; AI kontrolü açık olmadığı için listede" / "Held; in the list because the AI check is not
on"; `hold.released.ADMIN_PULLED_IN` "Bir admin incelemeye aldı." / "An admin pulled it into review.";
`hold.released.ADMIN_DECIDED` "Bir admin karar verdi." / "An admin decided it."; `hold.score` "Puan: {{score}}" /
"Score: {{score}}"; `hold.scores` "Puanlar: {{score}} ve {{confirm}} (ikinci kontrol)" / "Scores: {{score}} and
{{confirm}} (second check)"; `hold.flaws` "Sayılan kusurlar: {{flaws}}" / "Faults that counted: {{flaws}}"; `hold.rule`
"Kural: {{rule}}" / "Rule: {{rule}}"; `hold.pullIn` "İncelemeye al" / "Pull into review"; `hold.pullInHint` "Satıcıya
yeniden çekim önerildi. İncelemeye alırsanız bu tarama normal inceleme listesine girer; onaylamak ya da reddetmek de tutmayı
bitirir." / "The vendor was advised to shoot again. Pulled into review, this scan joins the normal review list; approving
or rejecting it also ends the hold."; `hold.errors.REVIEW_HOLD_NOT_FOUND` "Bu tarama artık tutulmuyor." / "This scan is no
longer held."; `hold.errors.ASSET_NOT_IN_REVIEW` "Bu sürüm artık inceleme beklemiyor." / "This version is no longer
waiting for review."; `ai.trigger.CONFIRM` "ikinci kontrol" / "second check"; audit `asset_release_hold` "AI kontrolünde
tutulan tarama incelemeye alındı" / "Scan held by the AI check pulled into review".

## 8. Tests and measurement

### 8.1 Unit (no database, no Blender, no network)

- A: `reviewGate` over a table of cases: every structural flaw and severity, the three score ranges, both
  confirming outcomes, every fail-open reason (judge off, FAILED, SKIPPED, cap, no evidence, wait over), shadow
  against enforced. The vendor projection carries `hold` only in mode `ENFORCED` and never a score.
- B: candidate guards (sizes, counts, largest component never offered); the directive function (no `photo`: no
  directive; suspected side: refused; wrong verdict for the kind: refused); schema closedness (unknown ids,
  duplicate ids, extra properties are refused); gate v3 on synthetic analyses, including a half-done directive.
- C2: slot derivation; a set missing a required view; a derived set ends with its source.
- Lists agree: every new vendor sentence has a key in both locales (the existing `missingCaptureAdviceKeys` style).

### 8.2 Database checks (the existing DB-check configs, on a scratch database only)

- A: the admin list's three queues over seeded lineages (root only, root and child, held, waiting, wait over); one
  hold per root (unique); release writes its audit row; approve and reject end the hold in the same transaction;
  two runners cannot both write a hold or enrol two confirming rows.
- B: one plan per root and analysis hash; the plan's runner under SKIP LOCKED; the reconciliation fallback.
- Migrations: each `up` and `down` runs on a copy of the schema.

### 8.3 Fixtures

- `~/.claude/jobs/68d19766/tmp/owner-scan/` (read-only): the 2026-11-15 hallway chair. Closed mesh, no loops, no
  frames. Use: B's **negative** case (no candidates, so no strategy call and no spend; v3 analysis equals v2 plus an
  empty list); D's and C's scan-measure input (feet: rear corners 1.5 and 18 cm off the floor).
- **Needed and not yet a fixture:** the 2026-11-16 chair of section 1 (three loops, frames, score 48). It lives in
  the test stack's database and buckets (`oc_test_1115`, `oc-test-assets`, `oc-test-evidence`). With the owner's go
  it is exported read-only to the owner's data folder outside git (frames are personal data; like
  `capture-spike-data/`). It is the positive case for A and the "no frame shows it" case for B.
- Synthetic for B (in git, no photos): the OC-07 evaluation meshes with holes punched at known places
  (`repair/eval/partial.py` style) and a loose fragment added; Blender integration test in the style of
  `repair.integration.test.ts`: every directive done or the child rejected, the patch's area and colour within
  bounds.
- Strategy and judge prompts: the judge instrument of 08b-0 (three calls per case) extended to the strategy call:
  the same answer per candidate in three of three calls is required before a verdict is trusted.

### 8.4 Measured on real products before a decision is trusted (rule 18)

| Decision | Measure | Trusted when |
| --- | --- | --- |
| A holds a scan | shadow holds against admin decisions | ≥ 30 decided scans, ≥ 8 holds, none approved (3, part A) |
| B closes or removes | per directive, the admin marks right or wrong on the detail page | ≥ 20 directives on real scans, none wrong; until then the directed child is shown to the admin beside the root and does not replace it |
| The judge's `repairEffect` | against the admin's choice between root and child | agreement on ≥ 9 of 10 |
| C2 frames are enough | C0: slot coverage, code checks, the owner's side-by-side choice | the owner prefers the built model on most products of a kind; opened per product kind |
| A new primitive | the owner's own product of that kind, built and compared | the owner accepts the model (as chair v7) |

## 9. Open questions for the owner

Each has a recommended first option.

- **Q1. From when is a low-scored scan kept away from the admin?**
  (a) *Recommended:* on the test stack at once; elsewhere first in "watch mode" (the system notes what it would have
  held, the admin still sees everything) until 30 scans show it holds no scan an admin would approve.
  (b) Everywhere at once. (c) Not until the 50 scans of rule 11 are judged.
- **Q2. May a vendor whose scan was held ask for a person to look anyway?**
  (a) *Recommended:* no; only an admin can pull a held scan in, from its own list. (b) Yes, once per product, with
  a "send to the team anyway" button. (c) Yes, always.
- **Q3. What counts as "low"?**
  (a) *Recommended:* under 50 **and** a serious fault of shape (hole, missing or melted part, fused surroundings,
  open side, wrong proportions), with a second check when the score is close to 50. (b) Under 50, whatever the
  faults. (c) Under 60.
- **Q4. An opening the AI says should be closed, and the photos show closed: may the system close it by itself?**
  (a) *Recommended:* yes, marked as a guessed surface for the admin, and only after 20 such repairs were checked by
  hand. (b) Only proposed to the admin, who applies it with one click. (c) Never; ask for a new shoot.
- **Q5. When a scan is held, who starts building the model from photos?**
  (a) *Recommended:* the vendor, with a button. (b) The system, automatically, for every held scan (0.1 to 1 USD
  each). (c) Nobody; only a new scan.
- **Q6. The consent text does not allow building a model from scan photos. What now?**
  (a) *Recommended:* amend the version 2 draft now, while it is still with the lawyer (five sentences, section 5).
  (b) Leave version 2 and write a version 3 later; building from scan photos waits. (c) Never build from scan
  photos; always ask for product photos.
- **Q7. Which new shapes does the builder learn first?**
  (a) *Recommended:* leaning slabs and curved bands (chair backs), because your test products are chairs.
  (b) Rounded cushions and poufs (sofas). (c) Rectangular woven and perforated panels (cane, rattan).
- **Q8. May about 8 USD of the 26 left in the trial budget be spent on these measurements?**
  (a) *Recommended:* yes (A free, B about 3, the frame test at most 5). (b) Only A and B (about 3). (c) Nothing now.
- **Q9. A held scan the vendor never shoots again:**
  (a) *Recommended:* it stays held and listed for admins; its photos go after 30 days as always. (b) It is turned
  down automatically after 30 days. (c) It goes to the admin after 30 days.
- **Q10. Should the phone choose the kept photos by direction (front, diagonals, side, back) instead of by
  sharpness alone?** (a) *Recommended:* first a half-day test on a device whether iOS gives the directions.
  (b) Skip it; ask the vendor for product photos when a view is missing. (c) Do it without a test.

## 10. Risks, and what is out of scope

**Risks**

- **A false hold nobody sees.** The judge is noisy and calibrated on four synthetic cases. Mitigations: structural
  flaws required, a confirming call near the line, shadow first, a sample of holds shown to admins. Residual: a
  vendor with a product that cannot be scanned better is stuck until an admin looks or the photo route is offered.
- **The gate leaks.** By design every failure opens it. During an outage or at a budget cap poor scans reach the
  admin as today. That is the price of never blocking.
- **B closes what should be open.** A model says `CLOSE` for a real gap. Mitigations: the cited photo, three-of-
  three agreement on the instrument, flat colour only, guessed faces marked, admin sees before and after, the first
  20 by hand. Residual: a wrongly closed slat gap on a published model if the admin misses it.
- **B raises expectations.** It does nothing for melted or made-up geometry, which is what the owner saw.
- **C2 gives a worse model than the scan it replaces.** Frames are small, slanted and not chosen by view. C0 exists
  to find that out for 5 USD before anything is wired.
- **Consent.** C2 without the amended text would use photos for a purpose their uploader did not agree to. The
  purpose key in code keeps it off until the text exists; nothing here runs in production while the texts are
  drafts.
- **Two runners and a worker in one flow (B).** A plan that never arrives must not lose v2's own repair: the
  10-minute reconciliation is the guard and needs its own test.
- **Blender on the live server.** B and the judge both need it; with `BLENDER_MODE=off` all of A to D are idle.
- **Rule 11 is changed by A.** The plan needs a new numbered rule in the owner's words before A is switched on.

**Out of scope**

- Any generative image-to-3D or image-generation service (rule 1), and any texture synthesis.
- Un-melting geometry, sharpening textures, removing baked light (OC-00 §7), mirroring a good half (07d).
- Open sides and tops larger than 25 cm (07b-2), fused floor and wall (07c).
- An automatic choice by the judge between a scan and a built model. It would need: the built model rendered with
  the scan's six views, a pairwise prompt, and agreement with the owner's own choice on at least 20 pairs.
- Auto-approval or auto-rejection: a hold is neither; publication stays an admin's decision.
- Part D beyond its assessment; the phone's frame selection beyond the device spike; rendering the judged views at
  512 px (a separate, already decided change that the code does not have yet, 2.5 item 1).
- Mail or push to the vendor about a hold; the vendor sees it where the scan's status is shown.

## 11. As built: part A (2026-11-16, not committed, not reviewed)

Owner decisions applied (plan rule 30 a; Q1 a, Q2 a, Q3 a, Q9 a): a judged scan is held when the rule says so; a hold is
neither approval nor rejection; every failure lets the scan through; only an admin pulls a held scan in; a held scan never
re-shot stays held. No environment was switched: every default is `off`.

**Rule** (`apps/api/src/capture-ai/review-gate.ts`, `gate-v1`, pure). Structural flaws as in part A. Major structural flaw
and score `< line − 7`: HOLD. Score in `[line − 7, line + 6]` (43 to 56 at 50): CONFIRM; with the confirming answer, HOLD
when the mean is under the line and the second names a major structural flaw, OPEN otherwise. Otherwise OPEN. A score
outside 0 to 100 or a malformed flaw list is OPEN.

**Data.** Migration `20261116150000_capture_review_gate`: `CaptureJudgementTrigger` gets `CONFIRM`; table
`capture_review_holds` (`root_asset_id` unique, `judgement_id`, `confirm_judgement_id`, `rule_version`, `mode`
`WATCH|ENFORCED`, `score`, `confirm_score`, `flaws` jsonb, `created_at`, `released_at`, `released_by_id`,
`release_reason` `ADMIN_PULLED_IN|ADMIN_DECIDED`, CHECKs). Reviewed rollback `prisma/rollbacks/20261116150000_capture_review_gate.sql`
(drops the table, deletes CONFIRM rows, rebuilds the enum and the `capture_judgements_auto_key` index). Not run anywhere.

**Settings.** `CAPTURE_REVIEW_GATE=off|watch|on` (default `off`), `CAPTURE_REVIEW_GATE_SCORE` (50),
`CAPTURE_REVIEW_GATE_WAIT_MINUTES` (15); documented in `.env.example` and `infra/.env.production.example`.

**Flow.** After the judge runner stores a DONE answer (`capture-judge.runner.ts` step 7), `CaptureReviewGate.afterJudgement`
(`review-gate.service.ts`) runs: AUTO → HOLD (writes the hold), CONFIRM (enrols one CONFIRM row: same asset, same evidence
set, same prompt; not under the daily caps; refused when the lineage ever had one, checked under the enrolment lock) or
nothing; CONFIRM → HOLD or nothing; ADMIN → nothing. The hold is written only while the judged version is in review and no
admin decided the lineage, `ON CONFLICT (root_asset_id) DO NOTHING`. A lineage with a hold row (any mode, ended or not) is
never decided again. Nothing happens with the gate `off`.

**Admin.** `GET admin/assets?queue=open|held|waiting` (status ADMIN_REVIEW only; default `open`), `GET
admin/assets/review-queues` (counts and mode), `POST admin/assets/:id/release-hold` (enforced open hold only; audit action
`asset.release_hold`; 409 `REVIEW_HOLD_NOT_FOUND` / `ASSET_NOT_IN_REVIEW`). Approve and reject end the lineage's open hold
in their transaction (`ADMIN_DECIDED`; `reviewHoldEnded` in their audit metadata). `GET admin/assets/:id` carries
`reviewHold` (state `HELD|WATCH|RELEASED|INACTIVE`, both scores, the flaws that counted, rule version). Web: three queue
chips with counts on the models list, a hold card with "Pull into review" on the review page, the `CONFIRM` trigger label,
the audit label.

**Vendor.** `aiReview` (DONE) gets `hold: { reason: 'LOW_SCORE' }` only for an enforced open hold while the gate is `on`.
Web model page and phone status screen: until `CAPTURE_HOLD_SENTENCES_RELEASED` was set, a held scan showed its tips as
today and nothing false or unread: no publish-lock box, no status word in the version history, no "our team decides" line,
no phone status line, no "shoot again". The owner read and approved the hold sentences on 2026-11-16 (OC-00 rule 31) and
both constants (web, phone) are `true`: a held scan shows the hold sentence, the body, "shoot again" (phone: the scan for
the same product; web: inside the app only), "earlier shoot" in the web history, and still no publish-lock box, no
"in review" word and no "our team decides" line.

**Deviations from this spec, and why.**

1. Mode values are the owner's `off|watch|on`, stored as `WATCH|ENFORCED` (spec: `shadow`, `SHADOW`).
2. The hold is written right after the answer is stored, not in the same transaction: a gate error must never turn a paid
   answer into `STORE_FAILED`. A crash between the two leaves the scan open (fail-open).
3. "One CONFIRM per lineage" is enforced in code under the enrolment lock, not by a partial unique index: PostgreSQL cannot
   use an enum value in the migration that adds it.
4. WAITING (spec "Never blocking") is: no hold row, and either a PENDING row of the lineage enrolled less than the wait ago
   or under a live lease, or no row yet with the `before` renders, a live evidence set at the required consent version and
   a version updated less than the wait ago. There is no "reached review at" column; `updated_at` stands in. The uploader's
   consent is read as the set's recorded version (the runner re-checks the grant before any call).
5. An admin's re-judge (ADMIN) never holds: an admin is already looking.
6. Watch mode makes the confirming call for real (0.10 to 0.15 USD, at most one per lineage), so that what would have been
   held is known.
7. Not built: the `sampled` column and every-fifth-hold sample (3, step 4), the costs-page line, `captureHold.released`,
   `captureHold.askTeam` (Q2 a). Released holds and decisions are recorded on the hold row for the measurement.
8. The confirming call's ledger operation id is `judge-<id>` (spec 6 said `gate-<judgement id>`): it is a
   `capture_judgements` row, and `capture_judgements_operation_id_check` fixes that form.
9. Found in the code, not in the spec: the publish lock (`vendor-products.controller.ts` `activate`) refused activation
   while any root is in ADMIN_REVIEW, so a held scan never re-shot would have kept its listing a draft for ever. With the
   gate `on`, an enforced open hold is left out of that count.

**Tests.** Unit: `review-gate.spec.ts` (every flaw and severity, the three ranges, both confirming outcomes, fail-open
inputs, modes and projections), `review-gate.service.spec.ts` (the runner with a scripted fake client: hold, confirm,
disagreement, one CONFIRM ever, decided meanwhile, ADMIN, gate error, off, watch), `judge-projection.spec.ts`,
`vendor-products.controller.spec.ts`; web `ReviewHoldCard.test.tsx`, `AdminModelsPage.aiColumn.test.tsx`,
`VendorModelPage.capture.test.tsx`, `aiReview.test.tsx`; phone `objectCaptureScreens.test.tsx`,
`objectCaptureAdvice.test.ts`. Database checks written, not run: `apps/api/test/capture-review-gate.db-check.ts`
(`pnpm --filter @keyif/api test:capture-review-gate-db:reviewed` on a disposable database).

**Open for the owner.** Reading of the admin lines (the vendor sentences of 7.1 that were built were read and released
on 2026-11-16, rule 31); whether a held scan's history label
and the lifecycle step "admin review" should change once released; the publish-lock change (9); whether the size re-check
of an older rejected scan may proceed while a newer held scan exists (today it answers BUSY). Watch mode is not invisible:
the confirming judgement becomes the newest one, so the vendor's tips and the admin's AI note show its answer, and the
tips read "being prepared" while it runs. A lineage recorded in watch mode is not decided again when the gate is switched
on. The queue chips show in every mode. The waiting queue's FAILED, SKIPPED, cap, no-evidence and wait-over cases are
covered only by the (unrun) database check.
