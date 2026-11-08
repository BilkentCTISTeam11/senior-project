# M9-1c — Generation trial: phone crop → generated GLB → editor (rev 2, 2026-11-08)

Rev 2 applies the architect review (orientation snap, uniform fit, key not URL, server-owned field, write-ahead
ledger, equal inputs, timing split).

## Owner decisions this spec rests on
- 2026-11-08: catalogue matching stays a strict gate; almost none of the owner's items reach the 95 % bar against the
  ABO-based catalogue, so move to generation. Goal of the trial: build the item, put it in the room and measure
  **cost per item/room (fal spend)** and **how long until the editor shows the finished room**.
- 2026-11-08 budget: stay inside **100 TL** (≈ $2.08 at ≈ 48 TL/$): SAM 3D on 10 items, TRELLIS 2 and Hunyuan3D
  v3.1 Rapid on 3 items each (the same 3), then extend the best one later.
- 2026-11-08: the owner approves uploading the object crops of his own home (test account only) to fal for generation;
  ask fal to delete them after the trial where the API allows.
- 2026-11-04 (M9-00-plan): trial compares `fal-ai/sam-3/3d-objects`, TRELLIS 2, Hunyuan3D v3 Rapid side by side; price
  confirmed before first call; Hunyuan licence (Tencent) reviewed before any production use; no per-room cap later.

## Prices (fal model pages, read 2026-11-08)
| Endpoint | Price | Calls | Cost |
|---|---|---|---|
| `fal-ai/sam-3/3d-objects` | $0.02 / generation | 10 | $0.20 |
| `fal-ai/trellis-2` (resolution 512) | $0.25 | 3 | $0.75 |
| `fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d` (enable_pbr false) | $0.225 | 3 | $0.675 |
| **Total** | | 16 | **$1.625 ≈ 78 TL** |

Hard guard in code: a **write-ahead ledger** (`~/m9-match-data/gen/ledger.jsonl`, file lock for concurrent workers).
Before submit it reserves the price; it refuses any call that would take reserved + spent over **$2.00**, any endpoint
or parameter set not in the table (TRELLIS resolution > 512, Hunyuan PBR on), and a second paid call for the same
(object, endpoint) unless `--retry` names it. The fal `request_id` is persisted right after submit; on restart the
tool resumes polling and never resubmits. A crash between submit and persist leaves a `pending-unknown` entry that
blocks resubmission until resolved by hand. A 429/5xx on submit is not spend (reservation released). Max poll time
15 min, then cancel (cancel only works while IN_QUEUE; a running request is billed and stays counted). No automatic
resubmit. Headroom is $0.375, so at most one TRELLIS or one Hunyuan retry fits.

## Inputs
- Room `01a1bb98-549e-743f-9d8a-2edfa809f817` (keyif_m9), 17 objects with crops (`room_object_crops`, private bucket
  `keyif-m9-private`, read via `m9_match.roomdata.S3Reader`, loopback).
- Selection (`select`): rank objects by best crop score × sharpness × visibility; take 10 with category diversity (at
  most 3 chairs). The 3-model subset: the best chair, the best armchair/sofa, the best cabinet/storage (the owner can
  override by object id). One crop per object (the best); later runs may add views.
- Per call, every endpoint gets the **same input**: the crop cut to `boxInCrop` + 3 % margin, uploaded once to fal
  storage. SAM 3D additionally gets one `box_prompt` covering that object inside the tight crop and
  `export_textured_glb: true`. Seeds fixed and recorded. (Equal inputs so quality differences come from the model.)

## Pipeline (offline tool `tools/m9-match`, new module `m9_match/gen/`)
1. `gen plan --room R`: selection + cost table; prints the plan and the exact $ total; writes nothing paid.
2. `gen run --room R --plan P [--only endpoint]`: for each planned call, check the ledger, upload, submit via the fal
   queue REST API (`queue.fal.run`, plain HTTP, key from `~/.config/renoda/fal.env` read at runtime, never logged,
   never in argv, redacted from errors), poll, download outputs to `~/m9-match-data/gen/<room>/<object>/<endpoint>/`
   (0700/0600). Record per call: request id, endpoint, params, price, queue wait, run time, download time, bytes,
   status. Calls run concurrently (≤ 4 in flight) so the room wall time is measured as well as per-item time.
3. `gen fit`: load each GLB/OBJ (`trimesh`, MIT; offline tool only, not shipped), convert to glTF Y-up if the output
   is in camera space (check SAM 3D's first output axes and record the finding), keep the largest connected
   component(s) covering ≥ 95 % of the area, drop floor planes/backdrops, decimate to ≤ 50k triangles, orient (below),
   recentre to bottom-centre, **scale uniformly** so the dominant axis matches the captured box (height for seating
   and appliances, width for storage/tables/sofas), write `fitted.glb`. Report: raw triangle count, file size, bbox aspect vs
   the captured box (per axis ratio after uniform scale), and whether the texture is baked or vertex colour.
4. `gen place --room R --pick <object>=<endpoint>…`: copy the chosen `fitted.glb` to the local asset bucket under an
   unguessable key `gen/<room>/<random uuid>.glb` (content type `model/gltf-binary`; check the bucket's CORS for the
   editor origin) and write `generatedModel` onto that captured object (below) directly in the keyif_m9 room row.
   Never store fal-hosted URLs (they expire). Backup of the room row first (scratchpad). Default pick: SAM 3D for all 10; the owner switches per
   object after viewing.
5. `gen report`: one table per object × endpoint (cost, times, triangles, size, aspect error) and room totals
   ($ per room, wall time from first submit to all placed). Also writes a small local HTML comparison page (served by
   the existing review server under `/gen/<room>`) with the crop and a `<model-viewer>`-free three.js preview of each
   output so the owner can pick per object; picks are recorded like labels (append-only JSONL).
6. `gen purge`: delete fal-side files where fal's API allows (record what could and could not be deleted).

### Orientation
- Frames agree (architect check): `roomCropAzimuthBin` = atan2(local.x, local.z) is the angle from +Z toward +X in the
  object frame, the same convention as three's R_y and the editor's `rotationY` = atan2(-t[2], t[0]).
- A front-+Z generated model faces its input camera. Rotate it by φ = (b + 0.5) × 45° about Y (three convention,
  no sign flip) so that side faces the camera's direction in the object frame.
- The bin is ±22.5° coarse and the box is axis-aligned, so after rotating by φ compute the mesh's oriented bounding box
  yaw and **snap to the nearest 90°** relative to the box axes before scaling. Record φ, the snap and any override.
  (Later phone builds should store the exact azimuth in the crop meta, not only the bin.)
- SAM 3D's pose metadata, if camera-relative, can replace the bin: un-rotate to canonical, then apply φ. Use it only if
  the first output confirms its frame.
- The RoomPlan-frame vs editor-yaw relation is an open QA point (`capturedYawToGlbFront` is identity,
  `packages/scene-engine/src/proxyPicker.ts:31`). The trial records θ and supports a per-object yaw override in 90°
  steps (`gen place … --yaw <object>=90`); the owner's visual check decides, and the result goes back into this spec.

## Editor support (repo change, small)
- `packages/scene-schema` (zod; unknown keys would be stripped on parse): optional
  `CapturedObject.generatedModel = { key: string matching ^gen/[0-9a-f-]{36}/[0-9a-f-]{36}\.glb$, source:
  'SAM3D'|'TRELLIS2'|'HUNYUAN3D', fit: 'UNIFORM'|'BOX' }`. A **key, not a URL**: the API builds the URL from
  `ASSET_PUBLIC_URL` when it returns the room, so the editor only fetches our own bucket. Also in the response types
  (`packages/api-client`).
- **Server-owned, not user-settable:** NOT added to any input DTO (`CapturedObjectInputDto`; `forbidNonWhitelisted`
  would 400 a client that sends it). Only the trial tool writes it (direct DB write in this phase). Every server path
  that rewrites `capturedObjects` (retype, structures/levels conversions, scene-engine `capturedEdits` /
  `retypeCapturedObject`, validation) must spread the stored object so the field survives; grep for rebuilds from key
  lists. Room copy by the same owner keeps it; templates and shares drop it (no purge there yet).
- Roomplan window pinged 2026-11-08 (additive CapturedObject field) and confirmed no collision.
- `apps/web` `CapturedObjectsMesh` / `CapturedProxy`: when `generatedModel` is present, load that GLB instead of the
  proxy template and fit it with the existing `fitCapturedProxy` (non-uniform to the captured box, bottom-centre, yaw).
  `fit: 'UNIFORM'` keeps the fitted GLB's own proportions (no stretch, bottom-centre, yaw); `'BOX'` uses the
  existing non-uniform `fitCapturedProxy`. The tool picks BOX only when every axis is within 15 % after uniform scale.
  Load failure falls back to the proxy/box. The editor logs (dev only) the GLB load time and bytes per object.
- Retype (`PATCH /rooms/:id/captured-objects/:objectId`, roomplan's "Bu bir dolap" sheet): when the category changes,
  drop `generatedModel` (a GLB of one kind is wrong for another); the patch path must spread the stored object, not
  rebuild it from a key list. Every DTO on the capture-create and patch paths lists the key, or the whitelist pipe strips
  it silently (P3-2g-i R4). Roomplan confirmed no collision on 2026-11-08.
- Not a PlacedItem, not a product, not counted, not in the catalogue. The existing "replace with product" still works.

## Privacy / CON-12 (test exception)
- Only the owner's test account behind ROOM_DETECTOR, local Mac stack (keyif_m9, local MinIO). Crops go to fal with
  the owner's approval; generated GLBs sit in the local bucket under random keys. Before any non-test use: signed URLs
  or a private asset route, KVKK text, and per-room purge of generated models (extend the crop purge).
- The fal key never appears in logs, reports, argv, commits or chat.

## Measurements to report to the owner
- $ per item per endpoint, $ for the 10-item room (SAM 3D), projected $ per room with each endpoint (TRELLIS/Hunyuan
  are extrapolated from 3 items; say so).
- **Machine time** per item (queue + run + download + fit + upload) and room wall time with 4 in flight, the 3-item
  subset run concurrently across all three endpoints; the clock starts at crop upload (scan end), not first submit.
  **Human time** (viewing and picking) reported separately. Editor load time and bytes (local MinIO has no network
  latency, so bytes are the portable number).
- Quality: owner's pick per object, plus aspect error and triangle/file size.

## Tests
- Ledger: refuses over-budget, unknown endpoint/params, duplicate paid call; reserves before submit; resumes a
  persisted request id after restart without resubmitting; pending-unknown blocks; 429/5xx releases; lock under
  concurrency.
- Key handling: key read from file, absent from logs/argv/exceptions (redaction test).
- Fit: bottom-centre, triangle cap, largest-component filter on a synthetic mesh with a floor plane, yaw from bin.
- Schema: `generatedModel` optional round-trip through zod; bad key rejected; input DTO rejects it; retype with a
  category change drops it, without one keeps it; other capturedObjects rewrites keep it; templates/shares drop it;
  API returns the built URL; editor falls back on load error and honours UNIFORM vs BOX.
- Place: writes only the named objects, backup exists, idempotent re-place.

## Rev 3: quality layers (2026-11-08)
Owner decision 2026-11-08: SAM 3D (`fal-ai/sam-3/3d-objects`) only; TRELLIS 2 and Hunyuan are dropped. Measured problems (room
01a1bb98): crops 190-410 px, dim crops (centre luma 71-91), 2 of 8 textures ~4x darker than the crop (unseen faces filled dark),
2 chairs failed in fal with HTTP 422 (empty segmentation from the box prompt).

- **Variant as ledger unit.** The ledger unit is (object, endpoint, variant). `variant = "v2"` is a NEW paid call (no `--retry`
  needed) in the same $2.00 budget; outputs go to `<object>/fal-ai__sam-3__3d-objects@v2/`, v1 stays untouched. `variant v2`
  is allowed for SAM 3D only. SAM 3D params: `image_url` plus exactly one of `box_prompts` | `mask_urls`.
- **Input v2** (`gen enhance`, offline, `m9_match/gen/enhance.py`; records in `<object>/input_v2.json`): A. exposure to median luma
  118 on the central half (gamma-aware, gain 0.8-2.2) + gray-world white balance (+-15 %) + fastNlMeans denoise (opencv-python-
  headless, Apache-2.0; PIL median fallback) + unsharp mask. B. short side < 768 px: 2x/4x Real-ESRGAN x4plus (BSD-3-Clause
  weights, `~/m9-match-data/models/`, URL + sha256 pinned) via spandrel (MIT) on mps/cpu, Lanczos fallback recorded, long side
  <= 1536. C. SAM 2.1 hiera-small (`facebook/sam2.1-hiera-small`, Apache-2.0, revision ee5bba1d82bb8749febdf90f45e84b687142ba03)
  prompted by the box (crop minus 3 % margin) + centre point; largest component, holes filled, dilated 2 px; sent as
  `mask_urls` (PNG, uploaded like the image) instead of `box_prompts`. Coverage < 5 % or > 95 % (or SAM 2.1 failure) falls back
  to `box_prompts` on the enhanced image and records why.
- **Texture v2** (`gen texture`, also run by `gen fit` and the `place` refit; `m9_match/gen/texture.py`): seen texels = faces
  within 75 deg of the camera direction (+Z rotated by phi + yaw override + snap + quarter turn), unseen > 100 deg. CIELAB
  mean/std transfer of the seen texels to the masked crop's object pixels (L gain 0.7-1.8, chroma spread 0.5-2); unseen texels
  with L < 0.5 x seen median blended 70 % toward the seen median colour. `fitted_v1.glb` keeps the plain fit, `fitted.glb` is
  texture v2; `fit.json.texture_v2` holds luma before/after and seen/unseen fractions.
- **CLI.** `gen plan --room R --variant v2` (cost, no write), `gen run --room R --variant v2 [--yes]`, `--retry O=sam3d@v2`,
  `gen enhance`, `gen texture`, picks/`place --pick O=sam3d@v2`. The comparison page shows original crop, enhanced input and
  v1/v2 cards side by side from the photo angle; the yaw buttons apply to both.
