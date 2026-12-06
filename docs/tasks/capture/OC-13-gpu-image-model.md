# OC-13 GPU spike: a model learned from the images (test 6 chair)

Date: 2026-12-05/06. Spike code: `~/work/oc-spike/scripts/gpu/` (spike git 43c1f56 .. 3876989 and later). Data: test 6
recorder (about 300 frames, 512x384) and 9 stills (12 MP), read in place. In-sample: one chair. Camera poses come from one
pose set (`out/v3a`). No paid calls.

## Why

The owner judged the part-based rebuild "toy-like, no likeness to the photo". The raw fused-depth scan looked more like the
chair but had debris and holes. Owner decision (2026-12-05): build the model directly from the images.

## Pipeline (all on the RTX 4070 Ti, about 2 minutes per chair after masks)

1. `prep.py` (Open3D venv) writes the training bundle in the object frame. Per view it stores:
   - the OpenCV world-to-camera matrix and K;
   - the image (stills downscaled to 1600 px);
   - a trimap projected from the fused cloud;
   - the LiDAR depth (confidence 2 only).
2. `sam_masks.py` (venv-sam) runs SAM 2.1 large (Apache-2.0 code and weights, local; owner approved the download).
   - Prompts: the box of the cloud silhouette, 12 positive and 8 negative points.
   - Views dropped as bad masks: score < 0.6 or more than 1 % in sure background (6 views: rec177–179, rec237, rec271, rec272).
3. `train2dgs.py` (venv-gpu) is our own small 2DGS trainer on gsplat 1.5.3 (Apache-2.0). We do not use code from the
   original 3DGS/2DGS repositories, which are non-commercial.
   - Labels: product = SAM mask; background = SAM background and not cloud-sure; ignore = disagreement plus a 5 px ring.
   - RGB loss over a random background colour, alpha → 1 inside the product and alpha → 0 in the background.
   - LiDAR depth as a weak prior: only inside the mask eroded by 9 px, and only where the splat is within 8 cm of the LiDAR.
   - 2DGS normal consistency term; learnable per-view pose delta; 7000 iterations, about 1 minute.
4. `tsdf_gpu.py` (venv-gpu) fuses the splat median depth with a GPU TSDF (3 mm voxels, 12 mm truncation).
   - **Free space:** voxels outside the rendered silhouette in 3 views and in 10 % of the views that see them are emptied.
   - **Reliability rule:** surface votes are trusted only when their count is at least 0.3 × the behind votes (minimum 3).
   - **Hull fill:** everything else comes from the silhouette hull (rule 19 fill for unseen interior).
   - **Mirror fill:** vertical symmetry plane fitted on the observed surface (mirror error about 1.1 cm); a voxel takes the
     mirror's value where the mirror has 1.5× more evidence.
   - **Clean-up and output:** 6 mm opening removes crumbs; continuous field, light blur, marching cubes (scikit-image,
     BSD), largest component, GLB.
5. `bake.py` (Open3D venv) builds the UV texture.
   - xatlas (MIT) unwrap at 120k faces and a 2048 px texture.
   - Each texel blends the top 3 views: the original 12 MP stills (score ×4) and every second recorder frame.
   - Visibility comes from the splat depth and the SAM mask.

## Results (test 6 chair, tape 50 x 60 x 101 cm)

| Model | W | D | H | Notes |
|---|---|---|---|---|
| Raw fused-depth scan (v3a, median of 7) | 47.4 | 58.3 | 100.0 | debris, holes, lumpy |
| Part-based rebuild | 49.4 | 61.0 | 100.9 | sizes were given from the cloud; shapes wrong ("toy") |
| Image-learned model (run6r3 / r3chk) | 47.1–47.2 | 61.5 | 99.7 | watertight; flare, side profile and separate legs right |

The measuring rule is the chair frame: front axis from the backrest band to the seat band, snapped to the footprint
rectangle; 0.5–99.5 percentiles of area-uniform surface samples.

- **Held-out views** (every 8th frame and still 4, no pose delta): PSNR on the SAM product 26.4 dB; IoU of alpha > 0.5
  against the SAM mask 0.80.
- **Texture bake:** 46.6 % of texels coloured from a view; the rest fall back to vertex colour. Specular highlights from
  the stills are baked in as white patches.

## What went wrong on the way (kept for the record)

- **SSIM term:** the trainer's own SSIM term made the loss rise, so splats became colour noise. It is now off by default
  (`DBG=ssim` re-enables it).
- **Band loss:** a band trained "over a random background colour" painted wall-coloured halos. SAM masks replaced the band.
- **Misleading held-out composites:** they were drawn over the photo and hid missing alpha. I told the owner the turned
  legs "come through" before this was checked, and corrected it. Composites are now drawn over flat grey.
- **Open3D ScalableTSDFVolume (0.20)** gave empty meshes on this machine, even for one view with an identity extrinsic,
  so fusion was rewritten in torch.
- **Terracing rings:** the "fingerprint" rings on the seat (owner's quality report, section 3) were geometry, not texture,
  as a clay render shows. Cause: the surface was built from a binarised occupancy field. Fixed by keeping the continuous
  field (3876989).
- **SAM-mask carving never ran:** a string replace missed, so `--samcarve` carved with the rendered alpha. With real SAM
  carving the mesh is not watertight. The best mesh therefore uses `--alphacarve` (the old behaviour, now explicit).
- **Cause of the remaining dents (stage bisect):** plain TSDF without hull, opening or mirror has a smoother back and seat
  but holes and curtains. The dents therefore come mainly from my fill rules: `rel` flips voxel by voxel between the depth
  surface and the hull. My earlier statement to the owner that camera poses were the cause was not established.
  - Changes that did not reduce the dents: 6-DoF pose deltas, stronger normal and depth terms, Taubin smoothing, and
    angle/edge weighting.
  - A "surface votes decide" rule (`--nearrule`) made it worse: it cut the top of the backrest and trusted spurious splat
    surfaces under the seat.

## Thresholds tuned on this one chair (overfitting risk, rule 40)

- **SAM:** score 0.6, bad-mask background share 0.01, 12 + 8 prompt points.
- **Training:** label ring 5 px, depth core erosion 9 px, depth gate 8 cm, depth weight 1, NC weight 0.05, 7000 iterations,
  stills ×4.
- **TSDF and fill:**
  - voxel 3 mm, truncation 12 mm;
  - carving: 3 views and 10 %, `rel` 0.3 / min 3, hull seen ≥ 20;
  - mirror: evidence 1.5× + 3; opening 6 mm; blur sigma 0.8 voxel.
- **Bake:** visibility 12 mm, cos > 0.25.

## Background agent: isolation sweep (results on disk; the agent stopped before writing its summary)

The `out/sw_*` runs re-run isolation and tracking with one parameter changed at a time.

- **Repeats:** four repeats of the baseline give W 52.2–52.8, D 64.5–65.0, front offset 13.6–14.6°.
- **Parameter sweep:** single parameter changes move W 46.5–62.6, D 53.3–65.4 and the front offset 1–19°.
- **Correction:** the agent's interim note ("tracking itself varies run to run") was wrong. The generalised isolation is
  highly parameter-sensitive, which is what makes the result unstable.
- **Status:** not frozen; the generalisation is not solved.

## Open

1. Dents on the back and seat. Next experiment: three separate counters (near, free, behind). Only free-dominated voxels
   become empty; the hull or mirror only fill voxels with no near votes; splat floaters are filtered first.
2. Fine detail on the turned legs. A leg is 10–15 px wide in the recorder frames and there are only 9 stills, so this is
   a capture problem: the app should ask for close-ups of details. That is an app change and needs a spec and an
   architect review first.
3. Texture: highlights are baked in and 53 % of texels fall back to vertex colour. Per-part PBR (leather vs painted wood)
   is not started.
4. Second pose set (e.g. `out/r1`) and new products with frozen parameters.

## Test 7: store chair (2026-12-06, in-app "Ölçülü çekim (test)")

- **Capture:** grey bouclé fabric, thin black metal legs with a foot ring. 7 stills and 299 recorder frames; owner walked
  around a static chair. Owner's estimate (not tape): W 49–50, D 58–60, H 88–92 cm, same measuring points as test 6.
- **Flow (from events.jsonl):**
  - The first recognise call was refused with `AI_BUDGET`. Cause: my spike wrote `OC13-parts` entries, one of them
    negative, into the OC-12 ledger, and the API's reader rejects both. Fixed: the entries were moved to
    `ledger-oc13-spike.json` and `ai_parts.py` now writes there.
  - Still 4 was requested as "left" and the guide AI labelled it "right" (90°), so the app and the AI disagree on
    handedness.
  - Still 5 was labelled "left" with `next: left`: the coverage sent to the guide never includes the still being judged,
    which is the "one more left side" loop.
  - Still 6 was requested as "front" and labelled "left".
- **Tracking:** 247 of 247 frames tracked in 5 min. The fused cloud measures W 47.8, D 56.8, H 86.5.
- **New generic rules:**
  - Stills 2 and 3 (segment 1, which has no recorder frames) borrowed poses from frames 76–89 s away in another ARKit
    session, so they are now left out. A still needs a tracked frame of its own segment within 2 s.
  - The 6 mm opening and the 12 mm TSDF truncation erased the about 15 mm legs, although the splat renders them
    (alpha > 0.5 on 97–99 % of the SAM mask). The fix fuses a local band below 42 cm at 1.5 mm, keeps all components
    with at least 300 faces, merges it into the main mesh (`merge_thin.py`) and uses opening 3.
  - The SAM-mask hull union (`--hullunion`) made it worse: it filled under the seat and still lost the legs.
- **Result** (`out/gpu/t7m`): W 49.1, D 60.5, H 87.2 cm.
  - Seat and backrest shape are close to the photo.
  - The legs reach the floor but are broken and rough, and the foot ring is missing.
  - The texture bake colours the legs grey, so the page shows vertex colour.
  - These settings are not re-run on test 6 yet, so a test 6 regression is still owed.
