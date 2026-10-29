# M8 — Room capture v2: a faithful, editable twin of a real home

Status: planned (2026-10-09). The planning session approved the spec list below; specs are written one at a time.

**Read first:**
- [M7-field-test-1-room-capture.md](M7-field-test-1-room-capture.md): the evidence;
- [M7-qa-status.md](M7-qa-status.md): open M7 tests;
- the M7-01a/01b specs and verification docs: current capture code.

**Owner-facing analysis:** https://claude.ai/artifact/TCRrqxgGYGgzGwKdhMWsKb.

## Owner decisions (2026-10-09 — do not change)
1. **Order:** P1, then P2, then P3, as listed below. P1 starts now.
2. **Recognise what RoomPlan misses, specifically:**
   - white goods (refrigerator, oven, hob, hood, dishwasher, washing machine, dryer, microwave);
   - air conditioners;
   - chandeliers and other lights (spots, pendants, lamps);
   - and the rest seen in field test 1: paintings, mirrors, curtains, rugs, plants, TV units.

   Each must come out as its own category, not as a generic "storage".
3. **Product principle.**
   - Every product a vendor can add must be usable in the editor against a scanned room, fitting the room and
     RoomPlan's data.
   - A scanned room's own contents and features are represented **by appearance, not as catalogue products**.
   - They stay **open to change**: move, resize, hide, change type, recolour, and **replace with a catalogue product**
     of the same kind.
4. **Measurements:**
   - the owner measures doors including the frame;
   - the wall between the kitchen and the corridor door is 0.33 m thick (the 1.14 m edge in the scan).
5. **Columns:** columns in the editor are ClickUp [z8tj1hbrua](https://app.clickup.com/t/z8tj1hbrua), assigned to
   Arda. The draft there plans `columns` in the room document (rectangular or round, floor to ceiling, collision and
   walkway). Capture must map columns, wall stubs and bulkheads onto that model. Coordinate through ClickUp before
   defining a schema of our own; ask the owner before posting.
6. **Models:** any Claude model and effort except Fable. In Codex, "codex astra" may be used.
7. **Raw scans are a production feature** (planning session, 2026-10-09). The last 10 per account are kept on the
   device for 14 days. The CAPTURE consent text gains a line, and "Keyif" becomes "Renoda" in it.
8. **Detection spike data:** the owner's walkthrough video, processed only on the owner's Mac (never in the repo,
   the cloud or a Claude session), plus a dev-only on-device build that logs detections and numbers only.
9. **Q1 answered: yes.** Average colours sampled from the camera, stored as hex only; the consent text gains a line.
10. **Consent text version:** before colours or detection ship, the consent gets a text version and existing users
    accept the new text once.
11. **Surface textures (G5), decided 2026-10-09 after [M8-research-report.md](M8-research-report.md).**
    - The target is option A: textures are baked on the device, and only plane textures are uploaded (areas behind
      furniture filled in, people blurred), with a consent line.
    - It ships **after M8** as its own milestone. The CON-12 change is agreed with the team and advisor first.
    - M8 itself keeps CON-12 as it is (numbers and average colours only).
12. **Room validation worker:** yes. The capture result is finalised in a `room-capture` worker queue (M8-17,
    research report §6.3), designed together with M8-05.
13. **Android (no LiDAR):** a separate spec before P3, not in M8. In M8, Android keeps no capture card.
14. **New taxonomy classes:** `spotlight` (recessed), `mirror`, `glass_door`, and the structure types
    `tray_ceiling_step`, `skirting`, `cornice`.
    - Detection still depends on G3.
    - Skirting maps onto `feature/editor`'s `baseboard` (height and thickness) after G1. Cornice has no editor model
      yet (team).
16. **After the M8-01a spike (2026-10-12, [results](M8-01a-results.md)):** no licence-clean candidate passes.
    - The best clean recipe (SigLIP 2 on Apple Vision proposals) reaches 8.7 % macro AP50 and finds 0/35 objects.
      The Objects365-trained D-FINE reaches 34.8 % and 20/35, but stays measurement-only.
    - The bottleneck is localisation: clean proposals cover 16 % of objects, against 69 % for D-FINE proposals.
    - Owner decisions:
      1. Chandeliers, spots, curtains and glass doors start as **manual "my items"** (elle yerleştirme) in the first
         release.
      2. **M8-01b becomes research:** proposals from RoomPlan surfaces + ARKit gravity, classified by SigLIP 2, on
         the phone, after the M7 phone tests.
      3. **Plan a licence-clean detector of our own** (option C).
      4. **Legal review of Objects365 weights is deferred**; product features come first.
      5. **Other homes are recorded when needed**, with consent, for evaluation and testing. The first step is a
         data and licence audit: [M8-18a](M8-18a-clean-detector-audit.md).
17. **Unrecognised items, three paths, all in the app (2026-10-12).** RoomPlan's 16 categories cannot be extended,
    so the owner wants all three:
    - **A, manual mark during the scan (M8-19, in M8):** an "Add item" button; the user picks a taxonomy key and
      taps the item on screen. The tap ray hits RoomPlan's live wall, ceiling or floor surface and the item is
      saved with a 3D position and anchor (`source` = manual). No model is needed. This implements decision 16.1
      (chandeliers, spots, curtains and glass doors as manual items) inside the capture flow. Post-scan "my items"
      (P3-14) stays for later.
    - **B, rules on RoomPlan boxes:** the M8-05b context classifier; new rules are added as the field data grows.
    - **C, our own detector (option C, M8-18):** detections are placed with the same ray and anchor code as A.
      Later, A only covers what the model misses.
    - **Training data (changes decision 8 for training only):**
      - Consented home and store videos and frames may be kept for training. They are stored only on the owner's
        RTX 4070 Ti PC, on an encrypted disk. They never go to the cloud, the repo or Claude, and iCloud Photos is
        off while collecting.
      - Each home is either training or test, never both. Stores are training only.
      - Written consent covers the use: training, test or both. A home's data is deleted on request.
      - No people, family photos or documents are filmed.
      - Field guide: capture-guide artifact https://claude.ai/artifact/WcUWtPatwo6yCmqq9aCKJK.
    - **Data supply:** the owner has 3 stores (2 furniture), 5–10 homes and is looking for more. That is enough for
      a pilot model and active-learning loops, not yet for the G3 go/no-go (≥ 20 instances, ≥ 3 homes per class).
      Appliance, lighting, rug and curtain stores are the priority for the classes with no public clean data.
18. **Teacher pre-labels and public data (2026-10-12).**
    - **Teacher pre-labels:** the grey-licence spike teachers (Grounding DINO / OWLv2 / Florence-2, Objects365
      D-FINE) may pre-label training frames, and the owner corrects them.
      - Every box records its provenance (teacher, corrected, or owner-drawn) in a ledger.
      - If the deferred legal review says no, models are retrained without teacher-originated boxes.
      - Teachers never ship in the app.
    - **Public data:** the commercial-OK public pool from M8-18a is downloaded to `ai-server:~/renoda/data/public`.
      It contains 120,416 images: Open Images CC BY 2.0, plus LVIS/COCO licence IDs 4/5/7. Each image keeps its
      licence and attribution in a manifest. Selection and balancing happen in M8-18c.
    - Setup: [M8-18b-training-box.md](M8-18b-training-box.md).
19. **Training and gate decisions (2026-10-13).**
    - **First label scope approved:** 8 broad keys (sofa, chair, table, bed, shelf, cabinet, mirror, television).
    - **Synthetic arm approved:** renders of catalogue models whose licence allows it (0–7,500 images, tracked as
      origin `synthetic` so they can be excluded).
    - **CC BY-SA images allowed** in training, with attribution kept in the manifest and ATTRIBUTION.csv.
    - **Camera permission text and consent v3 (colour sampling):** the owner agreed in principle. The final wording
      is shown to the owner before commit.
    - **G1 and G2 open:** `feature/editor` merged to main as PR #19 on 2026-10-13 and brings `structures` (columns,
      interior walls), `ceilingAreas` and `raisedAreas`. The owner approved Arda's PR and tracks its known issues as
      a ClickUp task. The deferred editor items (M8-10/11/12/13/15) can be re-specced against main.
20. **Editor edits, catalog categories, M9 (2026-10-13).**
    - **Per-design edits approved:** editor edits of captured objects (hide, colour, move, replaced by a product)
      live per design in `SceneDocument.capturedEdits`, are undoable and do not change the room's other designs.
      Type corrections that state the room's truth stay in the room document.
    - **M8-12 and M8-13** are specced and built in the M8 dev window (`renoda:m8-dev`), not here.
    - **Catalog categories for every replaceable captured type:** main already has `spot`, `perde`, `duvar-aplik`,
      `kapi` and `pencere` (PR #19). White goods and the air conditioner are missing and are added (proposed M8-20,
      M8 dev). Further taxonomy keys without a category are proposed to the owner first.
    - **M9 "faithful look"** gets its own plan: [M9-00-plan.md](M9-00-plan.md).
21. **G5 = A + B, B weighted (2026-10-13; extends decision 11).**
    - **Items:** the closest catalog product is tried first. Below a similarity threshold, the item's keyframes go to
      the server (option B), which builds a textured model of the item.
    - **Surfaces:** the server bake (B) is the primary path. The on-device bake (A) stays as the fallback for users who
      do not consent to B.
    - **Before B ships:** legal review (KVKK; production already runs on Hetzner + R2, so every M9 upload is
      cross-border), a production GPU host (never `ai-server`), separate consent scopes, encrypted keyframes deleted at
      validation or TTL, and a verified purge.
    - Details: [M9-00-plan.md](M9-00-plan.md) §2.
15. **Shiny-product neural pipeline:** a milestone after M8, starting with a 5–10 product pilot (research report
    §4.1). It is not part of M8.
16. **After the M8-01a spike (2026-10-12, [results](M8-01a-results.md)):** no licence-clean candidate passes.
    - The best clean recipe (SigLIP 2 on Apple Vision proposals) reaches 8.7 % macro AP50 and finds 0/35 objects.
      The Objects365-trained D-FINE reaches 34.8 % and 20/35, but stays measurement-only.
    - The bottleneck is localisation: clean proposals cover 16 % of objects, against 69 % for D-FINE proposals.
    - Owner decisions:
      1. Chandeliers, spots, curtains and glass doors start as **manual "my items"** (elle yerleştirme) in the first
         release.
      2. **M8-01b becomes research:** proposals from RoomPlan surfaces + ARKit gravity, classified by SigLIP 2, on
         the phone, after the M7 phone tests.
      3. **Plan a licence-clean detector of our own** (option C).
      4. **Legal review of Objects365 weights is deferred**; product features come first.
      5. **Other homes are recorded when needed**, with consent, for evaluation and testing. The first step is a
         data and licence audit: [M8-18a](M8-18a-clean-detector-audit.md).
17. **Unrecognised items, three paths, all in the app (2026-10-12).** RoomPlan's 16 categories cannot be extended,
    so the owner wants all three:
    - **A, manual mark during the scan (M8-19, in M8):** an "Add item" button; the user picks a taxonomy key and
      taps the item on screen. The tap ray hits RoomPlan's live wall, ceiling or floor surface and the item is
      saved with a 3D position and anchor (`source` = manual). No model is needed. This implements decision 16.1
      (chandeliers, spots, curtains and glass doors as manual items) inside the capture flow. Post-scan "my items"
      (P3-14) stays for later.
    - **B, rules on RoomPlan boxes:** the M8-05b context classifier; new rules are added as the field data grows.
    - **C, our own detector (option C, M8-18):** detections are placed with the same ray and anchor code as A.
      Later, A only covers what the model misses.
    - **Training data (changes decision 8 for training only):**
      - Consented home and store videos and frames may be kept for training. They are stored only on the owner's
        RTX 4070 Ti PC, on an encrypted disk. They never go to the cloud, the repo or Claude, and iCloud Photos is
        off while collecting.
      - Each home is either training or test, never both. Stores are training only.
      - Written consent covers the use: training, test or both. A home's data is deleted on request.
      - No people, family photos or documents are filmed.
      - Field guide: capture-guide artifact https://claude.ai/artifact/WcUWtPatwo6yCmqq9aCKJK.
    - **Data supply:** the owner has 3 stores (2 furniture), 5–10 homes and is looking for more. That is enough for
      a pilot model and active-learning loops, not yet for the G3 go/no-go (≥ 20 instances, ≥ 3 homes per class).
      Appliance, lighting, rug and curtain stores are the priority for the classes with no public clean data.

## Constraints that stay
- **CON-12:** never store a reconstructed mesh or camera images of the home. Derived numbers are fine: boxes,
  polygons, category labels, and (if the owner approves, see Q1) average colours.
- **Privacy:**
  - the CAPTURE consent text must describe anything new we derive;
  - raw scans stay on the device unless the user shares them.
- **Single flat floor today:** the room model has one `floorPolygon`, one `ceilingHeight` and `raisedAreas`
  (axis-aligned, positive elevation). The editor features on `feature/editor` (not merged yet) add `ceilingAreas` and
  `ceilingFrame` (tray ceiling).
- Wall thickness in the editor is a fixed 10 cm body drawn outward. There is no per-wall thickness yet.

## Scope draft (the planning session refines this; it is not a spec)

### P1 — small, unblocks more field scans (ships with M7 as M7-06 on `feature/mobile-m7`)
1. **Keep raw scans on the device.**
   - Keep the last 10 for 14 days, excluded from backup.
   - Settings → "Raw scans" lists them with share and delete.
   - It fixes M7 test B3.
2. **Export more from RoomPlan (CaptureResult v2):**
   - object `attributes` (sofa/chair/table/storage types);
   - `sections` (kitchen / living / dining / … with centres);
   - `story`;
   - wall `polygonCorners` / curve (all walls are already exported; the normalizer drops interior ones);
   - confidence;
   - door `isOpen`.

   The normalizer ignores what it does not use yet. Golden fixtures keep v1 and v2.
3. **Better scanning guidance.**
   - Before the scan: open curtains, keep doors open, walk along walls slowly, pause at steps and bulkheads, scan an
     open-plan floor zone by zone.
   - After the scan: hints such as "steps found, there may be a level change" and "this room looks open-plan".
4. **Rename the room inside the editor.**

### P2 — fidelity and editability (`feature/mobile-m8`, mobile + editor + schema)
5. **Review-screen corrections:**
   - opening width and type;
   - split a window into window + door;
   - object type, including structure types (wall stub, column, bulkhead, counter, stairs);
   - hide.
6. **Level changes:** low `stairs` objects (< 0.6 m) propose a level change. The user confirms the area and the
   height. It is stored with `raisedAreas`: the lowest level is the base and the rest is raised.
7. **Structure from scan:**
   - RoomPlan's interior walls, wall stubs and their thickness (measured where both faces are seen);
   - bulkheads: a high, thin "storage" whose top touches the ceiling;
   - columns.

   Map them onto Arda's `columns` / the editor's ceiling areas.
8. **Editor:**
   - captured items can be selected (what it is; hide / retype / replace with a product);
   - structure, furniture and stairs look different.
9. **Appearance (the "wrapper"):**
   - the type + attribute selects a `ProxyMeshTemplate` (A23), scaled to the box;
   - fallback to a box;
   - seed starter templates from the team's existing models.
10. **Colour and material** (needs Q1): average colours of walls, floor zones and objects, sampled on the device
    during the scan (custom `ARSession`, iOS 17), stored as hex only. Kitchen/wet zones from `sections` become floor
    zones with their own material.
11. **Recognition of missing classes** (owner decision 2). The research spike comes first:
    - on-device detection on ARFrames during the RoomPlan session;
    - 3D placement via LiDAR depth / raycast onto RoomPlan's wall, ceiling and floor surfaces;
    - fusion across frames;
    - output: new `capturedObjects` with specific categories and an anchor (floor / wall / ceiling).

    Candidates to verify (licences matter: no AGPL/GPL in the app):
    - fixed-vocabulary detectors trained on large indoor vocabularies (for example Objects365-trained RT-DETR / D-FINE,
      Apache-2.0);
    - open-vocabulary detectors (OWL-ViT/OWLv2);
    - region proposals + zero-shot crop classification (SigLIP 2, Apple Vision `ClassifyImageRequest`, Create ML).

    Licence research (2026-10-09): Objects365 is academic-only, so weights trained on it (most RT-DETR / D-FINE /
    Grounding DINO / OWL checkpoints) are grey and used for measurement only. MobileCLIP weights, DEIMv2, YOLO-World,
    YOLOv9 and Ultralytics are excluded.

    Wall items (paintings, mirrors, AC) may also use plane + rectangle detection. Measure precision/recall per class
    and position error on field scans before shipping.
12. **Shared taxonomy:** one canonical category list maps RoomPlan classes, detector classes, catalogue categories
    (`Category`, `CategoryPlacementRule`) and proxy templates. A scanned item and a vendor product of the same kind
    are interchangeable in the editor (owner decision 3).

### P3 — separate phase, team decision
13. **Multi-room and multi-storey capture** (RoomPlan `StructureBuilder` → `CapturedStructure`) and an editor that
    holds several rooms and floors with stair voids. This changes the web editor architecture: plan it with the team.
14. **Manual "my items"** for anything still unrecognised (generic lights, decor, curtains), placed by hand.

## Open questions for the owner (ask before the related spec)
- **Q1:** answered on 2026-10-09: yes, hex only (decision 9).
- **Q2:** P3 multi-storey: when should the team plan it? Who owns the editor side?
- **Q3:** should captured "my items" ever count toward vendor analytics? (Default: no; they are not products.)

## Approved spec list (2026-10-09)
Full Turkish plan: `~/.claude/plans/bu-oturum-renoda-mobil-typed-hamster.md`.

**M7-06 (P1, `feature/mobile-m7`):**
- **06a** CaptureResult v2: Swift serializer, error codes, v1/v2 normalizer with `meta`, golden test per version.
- **06b** Raw scan library: native store, Settings → Raw scans, review-screen share, consent line.
- **06c** Scan guidance, post-scan hints, localized category names. Thresholds are tuned on a real v2 scan.
- **06d** Room name in the editor menu, plus the DimensionsTab stale-name fix.

**M8 (P2, `feature/mobile-m8`) — gates:**
- **G1:** `feature/editor` merged.
- **G2:** Arda's columns model (ask the owner before posting to ClickUp).
- **G3:** spike go/no-go.
- **G4:** consent text version.

**M8 specs:**
1. M8-01a: spike on the Mac (2D).
2. M8-02: frame tap + phase 0 probe.
3. M8-01b/c: on-device 3D measurement and results.
4. M8-03: taxonomy constants.
5. M8-04: opening corrections in review.
6. M8-05: additive schema + DTO + anchor-aware obstacle rule.
7. M8-06: retype / hide in review.
8. M8-07: consent version and re-consent.
9. M8-08: colour sampling.
10. M8-09: detection in product (G3).
11. M8-10: structure as `kind=structure` (G1, G2).
12. M8-11: level change with `RaisedArea.inverted` (G1).
13. M8-12: captured items selectable in the editor, with per-design `capturedEdits` (G1; confirm with the owner
    first).
14. M8-13: proxy templates (G1).
15. M8-14: gate.
16. M8-15: ceiling analysis. Multi-plane fit on ARKit scene-mesh "ceiling" faces gives tray-ceiling steps,
    bulkheads and soffits, mapped onto `ceilingAreas`/`ceilingFrame` (G1).
17. M8-17: room validation worker (`ROOM_CAPTURE_QUEUE`, VALIDATED / NEEDS_USER / REJECTED, `needsUser[]`).

**M8-01a additions** (research report §8):
- measure the mirror/glass "points behind the wall plane" rule;
- the LVIS class map (rug, ceiling fan and dryer are missing);
- compare an open-vocabulary candidate (Detic / OV-DETR type) against a fixed-class LVIS-trained detector.

**After M8:**
- surface-texture milestone (decision 11, research report §5 and §6.4);
- Android spec (decision 13);
- vendor object-capture guidance for shiny products (research report §8 item 9);
- **completing products that cannot be flipped** (owner request, 2026-10-10, phone test D3). Many products cannot
  be turned over during object capture, so their bottom and back are never seen. The pipeline (AI or worker) must
  close them in a way that fits the product, e.g. a planar base cap plus hole filling in the worker's Blender step,
  or the neural pipeline (decision 15). Research and spec come after M7; ask the owner before choosing.
- **shiny-product neural pipeline** (decision 15): a server-side GPU worker using NeRO (MIT) or Ref-NeRF
  (Apache-2.0) turns 100–200 guided frames into shape + PBR material → GLB, then the existing checks and admin review
  run. It starts with a pilot of 5–10 real shiny products. Ask the owner about GPU hosting (Turkey or abroad) and
  cost before the pilot. Inria 3DGS and 3DGS-DR are excluded (licences). Rooms never use NeRF (CON-12, mirrors,
  not editable).

**Taxonomy candidates seen during the spike review** (2026-10-11, for M8-03; not spike classes):
- entrance furniture: coat rack, shoe cabinet;
- decor: vase / jug;
- structure: wall niche, cornice (already in decision 14);
- utilities: cable trunking, combi boiler, water heater;
- products that replace scanned elements: steel front door, interior doors, windows;
- surface materials (parquet, tile, paint, wallpaper) as vendor products. This is a team decision (catalogue and
  editor).

**Moved out of M8:** floor zones go to P3 (see [P3-multi-room-draft.md](P3-multi-room-draft.md)).

## Way of working
See the memory file `user-workflow` (it is kept in sync):
- specs in this folder;
- an Opus architect review before Codex gets a spec;
- Codex in tmux;
- reviewers after each part;
- a fixes doc, then commit;
- phone tests at the end with an artifact checklist;
- this folder's status docs updated;
- one ClickUp comment per milestone;
- push and PR only after the phone tests.
