# M9 — Faithful look: plan draft

> **Superseded 2026-11-21** for the order of work by [M9-NEXT-plan-2026-11-21.md](M9-NEXT-plan-2026-11-21.md)
> (packages N1–N10). Kept for history and for decisions 21 and §9, which still hold.

Status: **draft 2026-10-13**, written at the owner's request. The architect review is applied (review of
2026-10-13). The owner decided A + B (decision 21, below) and the §9 decisions. This is a plan, not a spec.

Context:
- [M8-00-plan.md](M8-00-plan.md): decisions 1–21. Relevant here:
  - decision 7 (raw scans on the phone);
  - decision 11 (G5 target A, superseded in part by decision 21);
  - CON-12.
- [M8-research-report.md](M8-research-report.md):
  - §4.1 neural methods;
  - §5 texture quality;
  - §6 layers K0–K5;
  - §6.4 G5 options, which also state that room frames do not leave the phone.
- [M7-04-visual-search-options.md](M7-04-visual-search-options.md):
  - visual search runs in our worker;
  - the query photo is processed in memory and never stored;
  - SigLIP 2 is provisional until M7-04b.
- [M7-03b-object-capture-module.md](M7-03b-object-capture-module.md): on-device Object Capture, vendors only (its
  decision 1).
- [docs/ops/deploy.md](../../ops/deploy.md): production is one Hetzner VPS plus Cloudflare R2.

## 1. Goal
The owner wants scanned items to look the way they do in reality and the room surfaces to look real. Every captured
item must stay movable, hideable and replaceable with a catalog product (M8-12, per-design `capturedEdits`).

| Part | User sees | Track |
|---|---|---|
| Captured item, closest product | "Bu ürüne benziyor": the nearest catalog product with its real 3D model | M9-A |
| Captured item, own look | When no product is close enough: a textured 3D model of the item made on the server from its keyframes | M9-B2 |
| Room surfaces | Real paint, wallpaper, parquet and tiles on walls, floor and ceiling | M9-B1 (server), M9-S (phone fallback) |

## 2. Owner decision 21 (2026-10-13): G5 = A + B, B weighted
- **Items:**
  - the closest catalog product is tried first (M9-A);
  - if the best match is below a similarity threshold, the item's keyframes go to the server (option B), which builds
    a textured model of it (M9-B2).
- **Surfaces:**
  - the server path (B) is the primary path because it gives the best quality (M9-B1);
  - the on-device bake (A) stays as the fallback (M9-S).
- **Why A stays:**
  - consent to B must be freely given, so B is opt-in;
  - a user who declines B gets the on-device bake (A), or colours only if they decline A too.
- **Conditions before B ships** (mandatory, not optional):
  1. **Legal review** (KVKK): home images leave the phone for servers abroad (§3).
  2. **A production GPU service:**
     - the training box (`ai-server`) never processes user data (decision 17);
     - host, region and cost are an owner decision (§9).
  3. **Separate, specific consent** for B (§4.3).
  4. **Retention:**
     - keyframes are encrypted;
     - they are deleted after processing, or after N days at the latest;
     - they are deleted at once on withdrawal, with a verified purge (§4.4).
- Decision 11 said "target A, plane textures only". Decision 21 extends it with B and with item appearance. The CON-12
  change is still agreed with the team and advisor before anything ships.

## 3. Constraints that stay
- **CON-12 today:** no camera images and no reconstructed mesh are stored. Each track below names its own bounded
  carve-out. M9-A needs no carve-out.
- **Room frames:** research §6.4 says room frames do not leave the phone. Option B is the deliberate exception, and
  only with B consent.
  - Do not confuse this with decision 8 in M8-00, which is the detection-spike data rule.
- **Decision 17:** detector training data stays on `ai-server` and never mixes with user data, in either direction.
- **Licences:**
  - no AGPL/GPL in the app;
  - no non-commercial weights or datasets in a shipped model or service;
  - built-in Apple frameworks are preferred.
- **KVKK:** production is a Hetzner VPS with Cloudflare R2. Every upload in M9 (A, B and M9-A vectors) is
  therefore a cross-border transfer of personal data, not only B. Legal review covers the whole milestone. This note
  is general information, not legal advice.
- **RoomPlan** gives walls, openings and `floors` with `polygonCorners` (serialized since M7-06a,
  `RoomCaptureSerializer.swift:32-34`). It gives no ceilings and no texture coordinates.
- **Platforms:** capture is iPhone with LiDAR only. The web editor displays the results. Android gets its own plans
  after the iPhone features are done (§9.6).

## 4. Shared foundation (M9-0, before any track)
All tracks need it, and none of it exists today.

### 4.1 Private storage
- **Today:**
  - one R2 bucket whose public domain is `ASSET_PUBLIC_URL` (`deploy.md:21`);
  - `put()` sets public, immutable caching (`apps/api/src/storage/storage.service.ts:86-91`);
  - the worker writes public URLs (`apps/worker/src/storage.ts:27-30`).
- **New:**
  - a second, private bucket with no public domain;
  - documents store keys, never URLs;
  - reads use short-lived signed URLs;
  - keys are prefixed per user, for example `u/<userId>/rooms/<roomId>/…`.
- `CapturedObject.textureUrl` already exists in scene-schema (`index.ts:95`) as a URL. M9 must not use it for private
  content, and the spec decides whether to deprecate it.

### 4.2 Purge
- Room, Design and User are soft-deleted today (`Room.deletedAt`, `designs.service.ts:198`), and no storage is purged.
- A purge job hard-deletes private objects and rows when any of these happens:
  - room or design deletion, after a short undo window;
  - consent withdrawal, immediately;
  - account deletion.
- The job is verified by an e2e test that lists the bucket prefix.

### 4.3 Consent scopes
- Capture consent is one rising version today:
  - M8-07 / M8-08 introduced `CAPTURE_COLOR_CONSENT_VERSION = 3`;
  - `ConsentType` is at `schema.prisma:156-161`.
- It cannot record "capture yes, textures no". M9 adds separate, specific scopes:
  - `ROOM_APPEARANCE_DEVICE` (A);
  - `ROOM_APPEARANCE_SERVER` (B);
  - `PRODUCT_MATCH` (M9-A).
- Declining a scope falls back gracefully: B → A → colours, and M9-A off → template.

### 4.4 Quarantine and validation (M9-F, built first)
- Every upload lands as `PENDING` and is not readable by the editor until the worker validates it (extends M8-17).
- Checks:
  - person and face re-check;
  - coverage and blur;
  - inpaint ratio;
  - decoded GPU size;
  - geometry hash.
- A failure is surfaced through `needsUser[]`.

### 4.5 Data model and release order
- **New table for surface textures:**
  - `roomId`, surface kind and `wallIndex`;
  - storage key, bytes, texel density;
  - geometry hash;
  - source `DEVICE | SERVER`;
  - status `PENDING | VALIDATED | REJECTED`.
- RoomDocument mirrors it the way M8 mirrors `surfaceColors`.
- **Editor material traps:**
  - `SceneDocument` fills in oak floors and white walls when it parses (`scene-schema/src/index.ts:294,296`);
  - unknown material keys fall back to oak (`apps/web/src/editor/materials.ts`, `materialByKey`).
  - Fix: an explicit `scan/*` material key, falling back to `surfaceColors`.
- **Release order:** scene-schema + API, then the editor, then the app. `forbidNonWhitelisted` is on
  (`apps/api/src/main.ts:29-31`), and zod drops unknown fields.

## 5. Tracks

### M9-A — Similar product match
- **Device side:**
  - each captured item's best frame-tap crop is embedded on the device;
  - only the vector, the taxonomy key, the measured size and `modelVersion` are sent.
- **Why on the device:** M7-04 sends the query photo to the server, but that rule is for photos the user chooses.
  Room-scan frames fall under CON-12 and §6.4.
- **Model:** SigLIP 2 B/16 is provisional until M7-04b picks the final model.
  - The fp32 export is 372 MB (`M7-04a-results.md:48`), so it needs 8-bit weights or an on-demand download to fit the
    app.
  - The API rejects a vector whose `modelVersion` differs from the catalog's: `ProductImage` holds one embedding and
    one version (`schema.prisma:652-653`).
- **Search:**
  - catalog products of the mapped category (M8-20) within a size tolerance;
  - only products with a validated 3D model;
  - top 5 returned.
- **Threshold:**
  - if the best score is below the match threshold, the review screen offers M9-B2 when the user has B consent;
  - otherwise it offers the template with swatch (M9-S) or plain colour.
- **Privacy:**
  - CLIP-family embeddings can be decoded into recognisable images, so vectors are personal data;
  - they are not stored after the search;
  - the `VISUAL_SEARCH` analytics event (it carries `userId`) is not emitted for room matches;
  - room matches do not consume the 30/day user quota.
- **Accepting a match** writes a per-design replacement (`capturedEdits`, provenance `matched`). The room document
  keeps the captured item.
- **Blocker:** real catalog photos and 3D coverage. Seed images are placeholders today (M7-04a). Until coverage
  exists, M9-A can ship in a discover-only mode ("benzer ürünler") without replacing.

### M9-B1 — Room surfaces on the server (primary, B consent)
1. **On the phone:**
   - the frame tap (M8-02) copies, downscales and JPEG-compresses keyframes into a memory budget;
   - ARKit buffers are never retained (`RoomFrameTap.swift:6-8,43-44`);
   - poses, intrinsics and exposure are stored with each frame.
   - The tap drops to 0 Hz at `.serious` (`CaptureUtilities.swift:126-131`), so the coverage map shows gaps instead of
     guessing.
2. **Before upload:**
   - the phone runs Vision person segmentation and face/text detection and drops or blurs those regions;
   - the user sees a preview of which walls will be sent and can remove any.
3. **Upload:** encrypted keyframes go to a private quarantine prefix with a hard TTL.
4. **On the server** (GPU service):
   - bake in RoomDocument coordinates after the normalizer, using scene-engine's UV rule (metres, u along the wall
     from its start vertex, `packages/scene-engine/src/extrude.ts:45,341`), keyed by `wallIndex`;
   - exposure compensation and seam blending;
   - masked regions are filled with texture synthesis or classical inpainting by default. LaMa / MI-GAN weights are
     trained on Places2 and need licence review first.
   - Encoding to KTX2 happens here, where Basis encoding is affordable.
5. **Cleanup:** keyframes are deleted when the bake is validated, or at TTL.
6. **Wall edits:** a geometry hash per surface. If the walls are edited, the texture is dropped and falls back to
   colour.
- **Display:**
  - an editor "Taranmış yüzey" material that can be toggled;
  - `KTX2Loader` must be added (absent on main);
  - a budget in decoded GPU MB, not only download MB;
  - a design can still repaint.

### M9-B2 — Item appearance on the server (B consent, below the match threshold)
- **Input:** for an item that M9-A could not match, the phone sends its best 4–8 masked crops with poses and the
  measured box.
- **Server:**
  - builds a textured mesh with an image-to-3D model whose code and weights allow commercial use (TRELLIS / TRELLIS.2,
    MIT, is the first candidate; licences of training data and weights are re-checked in the spike);
  - scales it to the measured box and orients it by the captured pose.
- **Output:** a private GLB, validated (M9-F), placed as the item's look. It stays movable, hideable and replaceable.
- **CON-12 carve-out:** a reconstructed mesh of one item, private to the owner, under B consent.

### M9-S — On-device fallback (A consent)
- Without B consent, the phone bakes plane textures itself:
  - texels are accumulated during the scan the way `RoomColorSampler` does, so no keyframe is held;
  - uploaded as JPEG/HEIC (ImageIO cannot write WebP), converted to KTX2 by the worker.
- Item swatches: a small tileable patch of the item's dominant material on the M8-13 template. This extends decision
  11 (planes only) and needs its own line in the A consent.

### M9-D — dropped (owner, 2026-10-13)
Customers will not capture their own items with Object Capture; it stays vendors only (M7-03b decision 1). An item's
own look comes from M9-B2 instead.

### M9-E — Shiny products (decision 15, catalog side)
- A NeRO (MIT) / Ref-NeRF (Apache-2.0) pipeline for reflective vendor products, producing mesh + PBR.
- It is not a room feature and changes nothing in CON-12.
- It could share the production GPU service with M9-B. Whether it belongs to M9 is an owner decision (§9).

## 6. Proposed order
1. **M9-0 foundation:** private bucket, keys and signing, purge, consent scopes, quarantine (M9-F).
2. **Spikes that need no legal sign-off** (nothing leaves the phone):
   - S1: device-side keyframe budget, coverage and masking on 3 rooms, including the oldest supported LiDAR iPhone
     (12 Pro);
   - S2: on-device embedding of frame-tap crops versus the server embedding;
   - S3: on-device plane bake (M9-S) quality.
3. **Spike on the GPU host** with the owner's own rooms only, after the host decision:
   - S4: server bake;
   - S5: image-to-3D item quality.
4. **Legal review** (KVKK, CON-12 wording with team and advisor) runs in parallel. B ships only after it.
5. **Build order:**
   - M9-A first, discover-only until catalog coverage exists;
   - then M9-B1 + B2;
   - M9-S alongside B as the fallback.
6. **Gate:** phone checklist, accessibility, Reality Checker, then PR.

## 7. Proposed acceptance gates (tuned after the spikes)
| Track | Gate |
|---|---|
| M9-A | Device vs server embedding cosine ≥ 0.98 and top-5 overlap ≥ 4/5 on the same crops. Top-5 has a "same kind, similar look" product for ≥ 70 % of items on a set agreed after S2 (owner judged). App size within budget (8-bit or download). |
| M9-B1 | Real (not inpainted) pixels cover ≥ 80 % of visible wall/floor area. No visible seam at 1 m (owner judged). Validated texture ≤ 30 min after upload. Keyframes gone at validation (purge test). |
| M9-B2 | Item model judged "recognisably the same item" for ≥ 60 % of 30 items. Box size error ≤ 5 %. |
| M9-S | Coverage as M9-B1 at ≥ 70 %. Bake ≤ 60 s. Thermal no more than one step above the state at bake start. No jetsam (peak memory) on a 12 Pro. |
| Privacy | Zero person, face or screen-text pixels on a seeded 20-room test set (planted photos, a mirror, a TV), reviewed by the owner on the phone. Purge e2e passes for all three scopes. |

## 8. Dependencies and risks
- **Dependencies:**
  - M8 complete (M8-08, M8-12, M8-13, M8-17, M8-20);
  - M7-04b;
  - a catalog with real photos and 3D models;
  - the editor team for textured surfaces and the new UI on web;
  - a production GPU host.
- **Risks:**
  - RoomPlan live-vs-processed drift: bake in RoomDocument coordinates;
  - memory and thermal limits during the scan;
  - mirrors and glass causing ghost textures (the M8 mirror rule is unmeasured);
  - masking relies on detection that has not passed G3; Vision person segmentation and the user preview carry it until
    then.
  - Future design thumbnails and share links render textured rooms, so they inherit the same privacy rules.
- **Backup finding (2026-10-13, outside M9 but blocks M9-0):**
  - the nightly `pg_dump` goes unencrypted to `backups/keyif-YYYYMMDD-HHMM.sql.gz` in the **same** R2 bucket that
    serves public assets (`infra/docker-compose.prod.yml:92-104`, `deploy.md:21,50`);
  - if public access is on for that bucket, a guessable key exposes the whole database;
  - there are no live users yet (owner, 2026-10-13), so the fix goes into the M7 pre-PR deploy runbook;
  - fix: a separate private backups bucket (or the M9-0 private bucket), encrypted dumps, and a retention lifecycle.

## 9. Owner decisions (2026-10-13)
1. **GPU host:** the provider does not matter to the owner. It is set up only in the late phase, and only once there
   is revenue. Approved approach:
   - Sizing: **24 GB VRAM** covers M9-B1, M9-B2 (TRELLIS.2 needs about 24 GB, community figure; check the model card)
     and catalog embeddings, run in sequence.
   - **48 GB** is needed if M9-E shares the host without blocking user jobs.
   - Start with per-job serverless GPU. Move to a dedicated EU host (Hetzner GEX130-class, 48 GB) when the monthly
     bill passes its price.
   - The GPU host is stateless: it holds no user data beyond the job in progress. Durable data stays in R2 and
     Postgres with off-site backups (see the backup finding in §8).
   - Development and spikes use the owner's own rooms only.
2. **Retention:**
   - B keyframes (the room photos chosen during the scan) are deleted at validation, with a hard TTL of 72 h.
   - The phone does not keep extra keyframes.
3. **M9-A threshold:** high. Below it, M9-B2 runs **only when the user asks** for it, with B consent.
4. **M9-D:** dropped. Customers do not capture their own items.
5. **M9-E:** a separate milestone after M9.
   - It starts with a 5–10 product pilot on per-job GPU.
   - It joins the shared GPU host only when M9-B runs there.
6. **Android:** out of M9. When the iPhone features are done, new plans bring the same features to Android.
7. **Legal:** the owner's sister, a lawyer, does the KVKK review for the whole milestone.

## 10. Not in M9
- NeRF or Gaussian splats of whole rooms, as measurement or display.
- Relighting / intrinsic decomposition (ScribbleLight, SAIL): research only.
- Android capture.

## 11. Capture-time labelling (owner ideas, 2026-10-31, relayed by roomplan)
These are not specced yet. Each part gets its own spec and architect review, and roomplan is pinged before any
RoomPlan capture change. Everything stores geometry only (CON-12): a point or box, the surface, yaw, a category key
and `source`. Frames and crops stay in memory and are discarded.
(Test-account exception, owner 2026-11-07: object crops, never full frames, may be stored and uploaded for `ROOM_DETECTOR` accounts; see `M9-1b-match-spec.md` C1 "CON-12 wording".)

- **Built-in wardrobes (approved):**
  - (a) a user "gömülü" toggle on storage objects;
  - (b) a geometry rule: storage that is flush with a wall, runs floor to ceiling and spans the wall suggests
    built-in, and possibly a recess behind the wall line. This may explain the 25–28 cm floor overshoot from the
    owner's tape session; roomplan confirms it from the raw scan.

  Evidence from run 1 (roomplan `P3-1-results.md`, 6b270d1e): deep built-ins flush with the wall come back as wide
  RoomPlan **doors**, with the wall line on the wardrobe front. Room 12 has a 298.6 × 252.7 cm door and room 13 a
  254.6 × 201.5 cm one, back to back. So rule (b) also looks at doors: a door wider than about 150 cm, or as tall as
  the room, that leads into no captured space suggests a built-in wardrobe, with the real wall behind it.
  Reclassifying such a door touches RoomDocument openings, which roomplan owns, so the interface is agreed with
  roomplan when (b) is specced.

  Recorded in roomplan `P3-1-results.md` (0306b93b). The ClickUp task waits for the owner; roomplan opens it, not
  M9. M9 plans (b) after M9-1a.
- **M9-1a+ (a), tap first (proposed, size S–M):**
  - Manual marks already exist: `RoomCaptureHost.swift` `enterMarkMode` / `mark(at:)`. The user picks a category,
    taps, and the tap is raycast onto RoomPlan surfaces with an ARKit fallback. Up to 40 marks, 5 s undo.
  - The extension: tap first, then run the detector on the current frame around the tap to suggest the class and
    box size; the user confirms or picks a class.
  - Add a "Diğer / bilinmeyen" choice. The `unknown` capture key exists, but `pickableCaptureKey` excludes it on
    purpose, so the spec decides how an unknown mark is represented.
  - Openings (glazing type, missed or partial openings) are RoomPlan surfaces owned by roomplan's capture track, not
    M9-1a+. Today `openings.glass_door` is the only opening key that can be marked, and it is a wall-anchored object.
    M9 can share the chip and cooldown from (b) as a reusable component.
  - **Live AR marker (owner requirement, phone test on 38584f25, 2026-10-31).** After "Eşya eklendi" the owner
    could not tell whether the scan went on or the item was boxed, because only RoomPlan's own boxes are drawn
    live. Each mark must be drawn in the AR view during the scan, like RoomPlan's 16 categories: a box or marker
    with the label at the mark, removable with undo. After saving, his marks were in the right place (curtain,
    wardrobe, bed, radiator).
  - **Size.** Default sizes can be wrong: a folded, narrow curtain became a full-size default curtain, while the
    radiator was right. This is evidence for the detector-hinted size above. When there is no hint, the user can
    adjust the size in review.
  - A replacement product should fit the marked item's size. That belongs to the catalogue match (M9-1b /
    Katalog v2), not to M9-1a+.
  - Native and strings only; no API change.
- **M9-1a+ (b), "Bu ne?" prompt (owner: "harika olur", size M):**
  - When to ask: a low-confidence detection, a class mapped to null, or a box where RoomPlan and the detector
    disagree.
  - How: a non-blocking chip anchored on the box, showing the top 2–3 classes, "Diğer / bilinmeyen" and a dismiss.
  - Rate limit: at most one open prompt at a time, with a cooldown.
  - Unanswered prompts become review suggestions.
  - What it needs: live per-cluster state and top-k classes in Release (today only the end snapshot leaves the
    detector), projecting the box onto the screen every frame, and a live comparison with RoomPlan objects.
  - Shares the class picker with (a), so it comes after (a).
  - Its thresholds and cooldown are set from the M9-1a phone-run data. Precision is about 0.36, so untuned prompts
    would fire too often.

### Owner-approved additions (2026-11-01, relayed by roomplan)
- **Built-in niches and cabinets (extends rule (b)).** A recessed shelf in an interior wall with two hinged doors
  (the owner's kitchen) comes back as part of the wall, as a `storage` box, or as a wide door. Rule (b) also covers
  recessed niches and cabinets in interior walls. Storage flush with the wall, or a 2-leaf door that leads into no
  captured space, gets the suggestion "Gömme dolap / niş". The "Bu ne?" chip ((b) above) can offer
  "Gömme dolap / Raf / Kapı". In review the user can hide the false door and mark the item as built-in. The opening
  reclassification interface is still agreed with roomplan.
- **"Ölç" tool during the scan (proposed for M9-1a+, next to tap-first (a)).** The user aims the crosshair at two
  ends of an item or an opening. ARKit raycasts give the distance, and the value is written to the size of the
  selected box or opening. Only numbers are stored (CON-12). Use cases: a folded curtain marked at its default
  size, a designer or custom item, complex glazing. The opening side touches RoomDocument openings, so roomplan is
  pinged before the spec.
- **Custom or designer items with no catalogue match.** A "custom item" box sized by the user, or the fal SAM 3D /
  TRELLIS fallback (M9-1c). This is already the pipeline direction.
- **Linear fixtures: exposed pipes and cable trunking (owner, 2026-11-07).** Heating, water and gas pipes and
  cable trunking that run inside the room are shown, because they shape the look and constrain placement, and pipe
  covers and trunking are sellable products. They are polylines, not boxes: the user marks the start, end and any
  corner points on a wall or floor with the same raycast as "Ölç", during the scan or at review. Then they pick the
  type (heating pipe, water pipe, gas pipe, cable trunking) and the diameter or width and the colour. Only numbers are stored (CON-12).
  The editor draws pipes as cylinders and trunking as thin boxes along the path, and they can be hidden. The
  detector is not used at first: box detectors are weak on thin, long items, so detection waits for segmentation.
  It needs new capture keys (`utilities.pipe`, `utilities.cable_trunking`) in the shared registry, so roomplan is
  pinged before the spec. It comes after the run (a) fixes 1–9 (M9-1a-verification.md).
- **Sockets and switches (owner, 2026-11-07).** Power sockets, light switches and TV/data sockets are shown. They
  constrain placement (no cabinet in front of a socket, the TV near one, sockets above the worktop). Switch and
  socket series are a sellable product category, and as-built and electrical plans need them. v1 is a manual mark:
  a tap on the wall plus the type (`electrical.socket`, `electrical.switch`, `electrical.data_socket`) and the gang
  count; the size comes from the standard plate (~8 × 8 cm per gang), and the mounting height comes from the raycast.
  The editor draws a thin plate on the wall, on a layer that can be hidden. The 61-class detector has no such
  classes, so `socket` and `switch` go on the retrain list for etiketleme-claude (small but distinctive; works at
  close range). New registry keys, so roomplan is pinged before the spec.

**Proposed order after the M9-1a phone run:**
1. M9-1a+ (a) tap-first, with a live AR marker, a detector-hinted size and the "Ölç" tool for objects.
2. M9-1a+ (b) "Bu ne?" prompt.
3. Built-in rule (b) for wardrobes, niches and cabinets, together with roomplan.
4. "Ölç" for openings, with roomplan.
5. Linear fixtures (pipes, cable trunking), with roomplan for the capture keys.
6. Sockets and switches (manual mark first, detector classes after the retrain), with roomplan for the keys.

M9-1b (catalogue match) and M9-1c (generation) run as their own track after the CON-12 carve-out and KVKK review.
Every step needs its own spec and the owner's go.


### M9-1c generation trial and tiers (owner, 2026-11-04)
- **Trial:** 10 of the owner's own items, the same inputs (3–4 masked views, measured box), run on
  `fal-ai/sam-3/3d-objects`, TRELLIS 2 and Hunyuan3D v3 Rapid, compared side by side. Tripo is out (owner: game-oriented,
  too expensive per room). It stays inside
  the 100 TL cap. Each endpoint's price is confirmed before its first call. The Hunyuan licence (Tencent) is reviewed
  before any production use. The trial starts after the CON-12 crop carve-out.
- **Tiers:**
  1. catalogue match;
  2. otherwise, the nearest licence-clean library model, scaled into the box and tinted with the scanned colour;
  3. otherwise, generation.
- **No per-room cap and no opt-in default (owner, 2026-11-04).** Generation runs for every item left over after
  tiers 1–2. Cost is controlled by the tiers and, during the trial, by the 100 TL cap.

### No-generation options (owner, 2026-11-04)
- **Tried:**
  - parametric models (item rebuilt from the measured box and a few parameters; the CV3 kitchen engine is the
    reference);
  - a kit of parts;
  - stretchable models (Katalog v2 end caps + middle slice).

  Parts kits and stretching apply only to some products.
- **Rejected:**
  - Object Capture: it needs a 360° walk-around;
  - photo billboards;
  - user-supplied product links. The goal is that the scan itself gathers what is needed.
- **The coloured smart box** is the last fallback. It overlaps tier 2.

### Similarity score and calibration (proposed, 2026-11-04)
One combined score drives catalogue matching, parametric fitting and generation QA. It has five signals:

| Signal | Measures | Source |
|---|---|---|
| Category | Same kind of item | detector, RoomPlan or the "Bu ne?" prompt |
| Size | Box vs product dimensions (e.g. ±15 %) | scan and product data |
| Colour and material | Colour distance (ΔE) | scanned colour sample and product texture |
| Appearance | Cosine similarity of image embeddings | DINOv2 or SigLIP (both Apache-2.0); item crop vs multi-view product renders |
| Silhouette | Mask overlap (IoU) at the captured pose | product render vs item mask |

- **Calibration.** The raw score is not a percentage.
  1. For 50–100 of the owner's items, show the top candidates on a review page.
  2. The owner labels each pair "aynı / benzer / farklı".
  3. Set the threshold so that "90 %" means the owner agrees with 90 % of the matches the system accepts.
  4. Re-calibrate later with corrections from the team and from users.
- **Uses of the score:**
  - catalogue match (tier 1);
  - parametric fitting: choose the parameters that maximise the score, i.e. analysis by synthesis;
  - generation QA: render the generated GLB at the captured pose and compare it with the crop; reject outputs
    below the threshold.
- **CON-12.** If the embedding runs on the phone (spike S2), only vectors leave the device. That may be enough for
  appearance matching. Silhouette and generation need the mask or crop. The carve-out decides which data may leave
  the phone: vectors only, or crops too.
- **Thresholds (proposed starting values, 2026-11-04).**
  - **Meaning.** The percentage is precision against the owner's labels, counting "aynı" or "benzer" as correct. It
    does not demand an identical product. The catalogue rarely holds the exact item, so an "aynı" threshold would
    send almost everything to generation.
  - **Hard gates.** A match is rejected whatever its score unless:
    - the category is the same;
    - each size is within ±10–15 %;
    - the colour difference is small. This gate is relaxed when the product is re-tinted to the scanned colour.
  - **Per tier:**
    - anchor items (sofa, bed, wardrobe, dining table, kitchen): 95 %;
    - mid items (chair, coffee table, TV unit, chandelier): 90 %;
    - small items and decor (lamp, plant, wall art, cushion): 80 %.
  - **Room-level check.** Scan 2–3 of the owner's rooms. He rates the room photo against the editor view from 1 to
    5 ("Bu benim odam mı?"); the target is 4 or more. If a room scores lower, find the item that breaks it and
    tighten that category. Final values are set after the owner's labelling and this check.

### Owner decisions after the M9-1a phone run (2026-11-07)

- Order: the 9 run (a) fixes (M9-1a-verification.md) → re-scan the same living room and compare → catalogue import →
  M9-1b match → M9-1c generation trial.
- **KVKK and the CON-12 carve-out are skipped for the test phase.** The owner will have all legal documents done
  before customers. Applied scope: item crops and generated meshes may be stored only for the owner's and the team's
  test accounts behind the detector flag, in private storage, purgeable per room; nothing reaches other users until
  the KVKK review, consent text and carve-out are written.
- The match test runs against the **live catalogue**: 266 curated seed products plus the 4,000+ imported products.
  Live R2 and the live DB stay read-only; the snapshot route is agreed with the catalog-v2 orchestrator first, and
  needs the owner's go.
