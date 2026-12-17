# OC-00 — Vendor-made 3D models: capture plan (Claude + worker)

Status: plan approved by the owner (2026-11-12). Branch `feature/object-capture`.

This plan supersedes AI-09 and AI-10 in `docs/tasks/ai/AI-00-plan.md` (Part B) and its decision 2 ("frames are kept
only for shiny products"). It builds on AI-08 (deterministic scan repair), M8 decision 15 and M9-E.

## 1. Problem

A vendor shoots a product wherever it stands: a store under track lights, a fixed room display, a workshop.

- Large products cannot be walked around, moved or flipped.
- The back and bottom of wardrobes and bed bases are never visible.
- Chrome, high-gloss lacquer, mirror and glass break photogrammetry.
- Hard light bakes shadows and highlights into scan textures.

Goal: the vendor reaches a good model alone, by the route that fits the product, and contacts our team as little as
possible. AI works as layers on top of deterministic code: **the model decides, code executes**.

## 2. Owner decisions (2026-11-12)

1. No generative image-to-3D service in the vendor flow. The pipeline is **Claude API + worker** only.
   The Claude budget is 200 USD per month.
2. First route to try: quality photos + optional video + **mandatory dimensions** → a model built on the server.
3. Every vendor scan keeps 8–12 downscaled reference frames in private storage. They are deleted when the model is
   approved, or after 30 days.
4. The editor gets a light environment map so that metals reflect.
5. Review: every model still goes to `ADMIN_REVIEW`, with an AI score, a short note and before/after images
   (one-click approval). A low score sends the vendor a specific re-shoot instruction. Auto-publish may follow after
   measurement.
6. The NeRF pipeline for shiny products (M8 decision 15, M9-E) stays deferred.

### Rules for the photo route (owner, 2026-11-13, after the first own product)

The owner judged the first model of his own product (right layout, plain box) not good enough, and a model with the
product's door frames, routed band, grips and real handles "much better". From that:

7. **Likeness is the requirement, not only layout.** A model must carry what makes the product recognisable: the
   detail of its parts, and the look of its materials and textures. A model with the right proportions and a wrong or
   missing surface is not accepted.
8. **The model is built in layers, with a check after each:** structure (volumes, layout, sizes), then the detail of
   each part, then materials and textures, then a comparison against the photos region by region. Several passes are
   fine when they give a better result.
9. **Materials and textures are chosen deliberately.** For every visible surface the kind, the colour, the gloss and,
   where it has one, the pattern are decided from what the photos show, and the same surface gets the same answer on
   every run.
10. **Close-ups are part of a shoot.** Where a part or a surface cannot be read from the overall photos, it is shot
    from near: materials, handles, grips, edges, legs. The flow may ask the vendor for a specific close-up.

### Review decisions (owner, 2026-11-14, after the first AI judgements in `OC-08-results.md`)

11. **An AI judgement never rejects a model.** It stays with an admin; the vendor sees the re-shoot advice at once.
    Revisited after about 50 judged scans are compared with admin decisions.
12. **Vendors see advice and a three-step band** (good, needs work, re-shoot), never the score.
13. **Consent texts:** the owner approves the wording; a text leaves draft only with the lawyer's written approval.

### The vendor's product flow (owner, 2026-11-14, after the first shoot with the app)

14. **The 3D model is a step of adding a product, not a separate place.** A vendor who adds or edits a product starts
    the phone scan for that product from the product itself; the scan opens with the product already chosen. (Built
    first, as a native button in the app's vendor panel on any product page, plus a button on the web model page
    inside the app.)
15. **The photos a vendor takes when adding a product are sorted by the system.** One set of photos serves the listing
    images, the photo-model route (front, both diagonals, side) and the detail and material close-ups; the system
    sorts them, says which view is missing, and asks for a specific close-up when a part or a surface cannot be read.
    Nothing is shot twice. (OC-08 pre-check classifies; OC-10 uses the sorted set; OC-06 owns the in-app capture.)
17. **The system chooses the route during the shoot** (owner, 2026-11-14, after a string chair scanned at 2 of 5): a
    pre-check looks at the first photos or the first scan frames and tells the vendor at once when a scan cannot work
    (thin parts, see-through weave, mirror, chrome, high gloss) and to switch to photos and video, naming the views.
18. **A scan that is too poor to keep is still a measurement** (owner, same day): its size and rough shape are used,
    the declared size is compared with it (a mismatch is asked back), Claude builds the model from the photos with
    that size, and the judge compares the repaired scan and the photo model against the photos and puts the better
    one forward. These layers must work well: each decision is measured on real products before it is trusted.
19. **No invented detail; every layer is meticulous from start to end** (owner, 2026-11-14: "Worker böyle
    çalışmamalı. Başlangıçtan sona kadar çok titiz çalışması gerekiyor."). The owner's cushion had straight linen
    lines; the model showed an X, made by our own code (a mirrored texture tile), not by Claude. So: every part,
    pattern, colour and path in a model must trace back to a photo, the scan or the stated size; code must not add a
    symmetry, repeat or shape the product does not have (texture tiles are wrapped, never mirrored, since 2026-11-14);
    and each layer carries an automatic check against the photos before its output is used: texture direction and
    scale against the swatch patch, frame paths against the frame views, parts not passing through each other, size
    against the scan. A failed check sends the part back or marks it for review; it never ships silently.
20. **Scan repair v2 goes live with the next deploy** (owner, 2026-11-14): `SCAN_REPAIR_VERSION` is set to v2 on the
    live server as part of the next deploy of this branch, after the usual backup; setting it back is the rollback.
21. **The referee's score does not rank or gate photo-model versions** (2026-11-14): the owner-approved chair v7
    scored 72 while v5 and v6, which he had corrected, scored 80. The vendor's acceptance and the code checks decide.
22. **Wording read and approved by the owner** (2026-11-15, "okudum onaylıyorum", after being given both files): the
    draft of `OBJECT_CAPTURE` text version 2 (tr and en) and the vendor advice sentences of OC-09
    (`OC-09-advice-texts.md`, including the "ask our team" sentences as written, without a quota clause). Per rule 13
    the consent text stays a draft, with its `TODO(owner, lawyer)` lines, until the lawyer releases it; the owner's
    part is done. A later change of either text needs his reading again.
23. **OC-10a accept and outcome wording read and approved by the owner** (2026-11-15, "Okudum, onaylıyorum", given
    `OC-10a-kabul-cumleleri.md`: the accept step, the run's outcomes, the accept and cancel errors, the admin card;
    source `apps/web/src/i18n/locales/tr.json` at 705bc75d). Decided the same day: (a) a turned-down model tells the
    vendor which of the three causes it was (our team, the automatic file checks, the photos or the consent no longer
    valid), one sentence per cause, so the API carries the cause; (b) the admin card shows each check row as its code
    plus the sentence the vendor saw. Sentences written for (a) and (b) need his reading.
24. **Owner decisions of 2026-11-15, evening:** the spending cap for this initiative's trial calls is raised from 30 to
    **50 USD** (23.72 used); OC-10a part 14 (the live check on the owner's own products, about 5 USD) is approved; the
    owner forwarded the `OBJECT_CAPTURE` v2 draft to the lawyer (the text stays a draft until the lawyer releases it).
25. **Owner decisions of 2026-11-15, later:** (a) the v2 draft's "Advice for the shoot" bullet is amended so that it
    covers the leave check (up to 12 of the kept scan photos, right after a scan); the amended draft replaced the
    copies in the lawyer's Drive folder, and the owner sends the lawyer the current text. The leave check stays off
    until that text is released and runs only for an uploader whose consent is at version 2 or later. (b) Read and
    approved: the three turned-down sentences (`MODEL_TURNED_DOWN_BY_TEAM`, `_BY_CHECKS`, `_CONSENT_GONE`), the
    phone's scan-warning and advice-card sentences (OC-09 M1b, M1c), and the two leave-check advice sentences
    (`SHOOT_BLURRED`, `TAKE_CLOSEUP`), which join the shared list. (c) On the phone the advice card's own sentences
    use the polite plural like the advice; "Vazgeç" on the scan warning returns to the product list.
26. **Owner decisions of 2026-11-15, night:** (a) "Cümleler okey": the part 8 check sentences of `b6b3aaa5` (by cause,
    COUNT_DIFFERS, PARTS_REMOVED, FRAME_UNMEASURED, the FRAME hint, the size row) and the phone's two pre-check
    sentences (`objectCapture.precheck.check`, `.unavailable`) are approved as written; the two open wording questions
    ("ayak" for a runner; "bulundu" on an unknown-cause flag) stay as built. (b) The owner tests by hand to find faults
    rather than reading the test plan first: a local test stack was set up for him (worktree `../wt-oc-test`, database
    `oc_test_1115`, Redis db 9, buckets `oc-test-assets`, `oc-test-review`, `oc-test-evidence` with a key of its own,
    API 3300, web 5473), with every capture feature on, the capture ceiling at 5 USD (his choice) and the phone built
    against it. The live databases and the other local databases are not used.
27. **A scan closed by the reconstruction** (owner's first real scan on the test stack, 2026-11-15: a hallway chair shot
    from the front and the sides only; the phone closed the unseen back and rear legs with a sheet in the chair's
    colour, so the mesh has no hole and scan repair v2, which starts from an opening, could do nothing; with a right
    listing size it would have gone to review unrepaired). Owner's decision: the phone tells the server what it shot
    (whether a pass was completed, the shot count and, if iOS gives them, the camera directions), so that the server
    knows which side was never seen; until that is live, a flag computed from the file is shown to the admin and the
    vendor and repairs nothing. The owner ended that scan himself, without a completed pass. Case and measurements:
    `OC-07-eval.md` "Case 2026-11-15". His other requests from the same test: the status screen must say that the
    vendor need not wait and can find the result later; the first model a vendor sees should already be the repaired
    one (options to be brought to him); a test product of his own rather than scanning onto a seeded product whose
    size is not the object's.
28. **Owner decisions of 2026-11-15, after the first hand test:** (a) the first model a vendor sees comes from the
    server: the raw on-device preview before the upload goes; the AR preview opens from the status screen once the
    server is done (the repair child's file when a repair was made, the uploaded one otherwise). Known and accepted:
    the vendor waits for upload and server and cannot check on site at once, and a scan closed by the reconstruction
    (rule 27) still shows its bad side. (b) A listing size that is not the object's: the tips step shows the listed
    size before the scan ("if it is wrong, correct it first"), and a web button re-checks the stored scan against a
    corrected size without scanning again. New sentences for (a) and (b) need his reading.
29. **Read and approved by the owner, 2026-11-15 late** (asked in the options dialog, each sentence quoted): the phone's
    `objectCapture.flow.noNeedToWait`, `listedSize` and `listedSizeCheck`; the web's `vendorModel.recheck.size` and
    `.button` and `vendorPhotoModel.consent.again`; the advice sentence `SIDE_NOT_SHOT`, which is released to vendors;
    and the two corrected phone tips (`tips.server`, `finishAnytime`), which no longer promise that the server closes
    unseen sides. Not yet read by him: the re-check's refusal sentences, `consent.notRenewed`, and the admin lines
    (closed-side note, capture facts, the audit action labels). He also asked for the test stack and the phone build
    to be updated with this evening's fixes.
30. **Owner decisions of 2026-11-16, after his second hand test** (a chair judged 48, with a hole and melted legs,
    went to admin review unchanged; he expected the AI to use the kept frames and have the faults fixed):
    (a) **a low-judged scan does not go to the admin**; the vendor is told to shoot again with the advice. "Low" is a
    score under 50 **and** a serious fault of shape, with a second check when the score is close to 50. This replaces
    rule 11's "no automatic threshold" for this one use; a hold is neither approval nor rejection, and every failure
    of the judge lets the scan through as before. (b) Order of work: the gate first, and at the same time a
    measurement of whether a model can be built from the kept scan frames (OC-11 C0, at most 5 USD, approved); the
    rebuild is wired in by what that shows; judge-directed hole closing comes last. (c) The consent version 2 draft
    is amended now, while it is with the lawyer, to cover building a model from scan photos; he reads the changed
    sentences first. Not asked yet, taken as the spec's recommendation until he says otherwise: outside the test
    stack the gate starts in watch mode (Q1), only an admin can pull a held scan in (Q2), a held scan that is never
    re-shot stays held (Q9). Spec: `OC-11-ai-directed-repair.md`.
31. **Read and approved by the owner, 2026-11-16** (options dialog, each sentence quoted): the five amended sentences
    of the consent version 2 draft (scan photos may also be used to build the model; files and the two Drive copies
    updated); the score gate's vendor sentences (`vendorModel.hold.*`, `objectCapture.hold.*`); and the sentences left
    unread by rule 29: the four re-check refusals, `vendorPhotoModel.consent.notRenewed` and the re-check's own
    "could not be queued" reason. All are released to vendors. He also asked for the gate to be taken into the local
    test stack and switched **on** there (a confirming judgement near the threshold costs 0.10 to 0.15 USD a scan).
    Still not read by him: the admin-only lines (closed-side note, capture facts, audit labels, the gate's admin card).
32. **The AI refinement layer** (owner, 2026-11-16, after his third hand test: a cantilever chair judged 64 with a
    floor slab fused under the chrome sled, which reached admin review unchanged). In his words: "sadece zemin
    tabakası da değil, üründe fotoğrafı inceleyerek ayrıntılarına kadar sandalyenin çeşitli kısımlarında küçük
    parçalarla düzeltmesi gerekiyor. Yapay zekanın çıkan modele bir üst katman olarak her zaman eksiksiz bir şekilde
    bu katmanı çalıştırması gerekiyor. [...] 0'dan model kurma olmayacak 3d object captureda, object capture bittikten
    sonra bir üst katman yapay zeka her zaman. Burada fotoğraflardan inceleyip karşılaştırıp hataları bulup buna göre
    ürünü kusursuzlaştırıp öyle gerçek önizlemede görmem gerekiyordu." And on the fused floor: "Zemin tabakası
    olmayacak." So:
    (a) after every object capture, an AI layer **always** runs on the scan: it compares the model with the kept scan
    frames, locates faults and has them fixed in Blender, part by part and down to small parts, under rule 19 (every
    fix traces to a frame, the scan or the stated size; an automatic check before a result is kept);
    (b) **a scan is never rebuilt from zero**: for object capture this replaces rule 18's photo build, OC-11 parts C0,
    C and C3; part D (replacing a damaged part, e.g. a melted tube, with a clean part fitted to the scan) is now in
    scope instead of deferred;
    (c) the vendor's real preview (status screen, AR) shows the **refined** model, not the raw scan;
    (d) a fused floor is removed entirely: the slab goes, the parts it swallowed keep their own surface, nothing else
    is added;
    (e) the order of rule 30(b) changes: the refinement layer comes first, starting with floor removal on this chair;
    the gate (rule 30a) stays and judges the final model. The 5 USD frame measurement (C0) is cancelled and its
    approval is not reused. Cost per scan and per month of the layer is put to him before any paid loop runs.
    Spec: `OC-11-ai-directed-repair.md`, revised.
    (f) **Two separate workflows** (owner, same day: "object capture için ayrı bir workflow, sadece resimle ve video
    ile ilerlenmesi ayrı bir workflow olarak ilerlenmesi gerekiyor"): the object-capture workflow (scan → AI
    refinement layer → refined model) and the photo/video workflow (OC-10a, model built from product photos and
    video) stay apart. A scan's frames never feed a photo build, a scan is not used as the photo build's
    measurement, and a photo model is not offered as the replacement of a scan. Rule 18's hybrid and the OC-11 row
    of section 10 are dropped for object capture; the photo/video workflow continues on its own.
33. **Owner answers on the refinement layer, 2026-11-16** (OC-11 revision 2, questions RQ1, RQ2, RQ4, RQ8):
    (a) cost: at most 1 USD per scan (usually 0.40 to 0.60), at most 10 refined scans per vendor per day, a monthly
    ceiling of 120 USD for the layer inside the 200 USD budget, after which only cleaning without AI runs; the
    per-vendor capture ceiling goes from 20 to 50 USD a month; (b) a replaced chrome part takes the chrome material
    from our list when the frames show chrome, never photo pixels; (c) the consent v2 amendment of rule 30(c) is
    reverted (b4a4ae30; the two Drive copies restored): under 32(f) scan photos never feed a build, and the earlier
    wording covers comparing and repairing; (d) up to 10 USD of the trial budget may be spent on slices 2 to 4 on his
    chairs, with each result shown to him. Not asked yet, the spec's recommendations stand until he says otherwise:
    RQ3 (an uncorrected scan is shown as uploaded with a sentence saying so), RQ5 (test stack at once, elsewhere watch
    mode first), RQ6 (the phone keeps checking up to 25 minutes), RQ7 (the photo route is named only before a shoot).
    Finding to fix in OC-10a: the photo-model run still takes the newest root scan as its measurement (`SCAN_MEASURE`),
    which 32(f) forbids.
34. **The refinement layer grows, 2026-11-16** (owner asked whether 10 frames and 6 renders are enough and whether
    light and texture can be part of the layer; told plainly that they are not enough for small-part detail, that the
    10 come from his early 8–12 decision and the 6 axis renders at 256 px were our choice). He chose all four
    additions: (a) **camera poses and paired comparison**: each kept frame's camera pose from the capture; the model
    rendered from exactly that pose and compared with the frame pixel by pixel, the AI interpreting the differences
    (a half-day device spike first: does iOS give the poses); (b) **materials per part** from our list (fabric,
    chrome, wood, plastic; extends 33b); (c) **light and highlight clean-up** of the texture by comparing the same
    surface across frames (needs the poses); (d) **symmetry repair**: a damaged side mended from the scan's own
    sound mirror side. Frames: stay at 12 downscaled until the spike shows whether more full-resolution frames are
    needed for re-painting a blurry texture; the consent text changes only then. An unseen side: the vendor is asked
    whether the product stands against a wall; if yes the back is closed flat; if not, the phone asks for one or two
    photos of that side (the close-up slots); without them the model carries a "back not shot" label.
35. **Photo route without the scan, 2026-11-16** (follows 32f): a photo-model run takes only the vendor's stated
    size as its measurement. The frame layer (part 8: legs, sleds and thin metal bars) checked itself against scan
    landmarks and can no longer run; until rebuilt, FRAME corrections run as PARTS. The owner chose to **rebuild the
    frame layer so that it checks itself against the product photos** (front, diagonals, side) fitted to the stated
    size; a new prompt and a paid trial of 2 to 3 USD, separate from the 10 USD of rule 33(d), are approved.
36. **Frame layer, after two failed paid trials, 2026-11-16** (2.564 USD spent on the Corta chair's shop photos: first
    the call ran out of tokens thinking, then the box corners the camera fit relied on do not exist on a round, open
    chair). The owner chose to redesign the fit on points that are really visible in the photos (each leg's floor
    contact, joints, the hoop's lowest and highest points) rather than stop; a new paid trial of 2 to 3 USD is
    approved for it. The flag stays off until a trial applies a frame that passes the checks.
37. **Refinement loop on the test stack, 2026-11-17**: after the independent review's fixes (bd79d75a), the owner
    asked for the loop to be switched on in the local test stack with a new phone build, and read and approved the
    seven vendor sentences of slice 2b (refining, done, nothing to fix, could not be corrected, the web label "Ham
    tarama", the stop-checking sentence, the frames-not-sent sentence); they are released (98794d94). A test-stack
    run costs 0.25 to 0.75 USD per scan from the 10 USD of rule 33(d). The photo-route frame layer (rule 36) is paused
    after a third trial (0.609 USD): the model confuses left and right points between photos; the owner was told it
    does not concern object capture.
38. **Part replacement, 2026-11-21** (slice 3, c5ea35f5: on his 2026-11-16 chair both chrome uprights were replaced;
    both sled runners were refused because their swollen 25 cm stretch has no sound ends). The owner chose: a
    swollen stretch with no sound ends may be replaced when the same tube is sound elsewhere and continuous with it
    through the scan's own surface; the path comes from the swollen stretch's own centre, the thickness from the same
    tube's sound part, never from a twin or a guess. He also asked for part replacement to be switched on in the
    local test stack once the independent review's findings are fixed (0.46 to 0.75 USD a scan from the 10 USD of
    rule 33d).
39. **The measured-skeleton route, 2026-11-26** (after his partial scan of the same chair, judged 38, nothing applied; the
    research and options are in `OC-12-measured-skeleton.md`). The owner accepted the new direction and four decisions:
    (a) **rule 32 and rule 35 change**: a scan and the photos become *measurements*; the model is built from a category
    template whose parts are fitted to the declared size, the phone's depth and the photos' shapes. "Never rebuild a scan
    from zero" (32) and "the photo route does not use the scan" (35) no longer bind this route; the refinement layer, the
    judge, the gate and admin review stay. Rule 19 still holds: nothing visible is invented; an unseen side is closed by the
    template and labelled "not shot". (b) **Rule 1 exception for experiment D5 only**: one hosted multi-view image-to-3D
    model may be run on our own chair as a comparison; its output never reaches a vendor, the catalogue or a listing.
    (c) **8 to 12 USD for experiments D1 to D7**, spend written before each one, stop near 12 USD. (d) **An ARKit depth and
    camera-pose capture screen on the test stack only.** The owner's hand tests (tape measurements, a scan with the new
    screen, other people trying it) come last, in one list. The Pro price (999 TL) is not final: costs treat the price as
    a variable.
40. **One workflow: fused depth + photos + AI + Blender on the server's GPU, 2026-12-05** (after device test 6 and the
    OC-13 spike, `OC-13-spike-fused-depth-test6.md`). In his words: "telefonda satıcının ürünün fotoğraflarını direktifler
    ile çekerek ve çeşitli çekim teknikleri kullanarak (etrafında dönerek, ürünü döndürerek, ürünün belli bir kısmını
    sadece çekerek ve görünmeyen kısımları mantıklı doldurarak vb.) arkada herhangi bir llm apisi + blender headless
    kullanarak sunucumda bulunan gpu'yu kullanarak [...] doğru bir şekilde 3d modelini çıkartmak istiyorum." So:
    (a) **Apple Object Capture is dropped** ("artık nesne tarama yok"). Rule 32 f's two separate workflows end. There is
    one capture workflow: the phone records directed stills plus continuous depth, pose and masks; the server fuses the
    shape (object-centric tracking, so the vendor may walk around, turn the product, or shoot only a part), textures it
    from the photos, and the AI and Blender finish it. Rules 32 b and 39's template-only model no longer bind this
    workflow; the refinement layer, judge, gate and admin review stay.
    (b) **Rule 19 changes for unshot regions**: "eğer bir yer çekilemiyorsa orası doldurulur, satıcı çekmek zorunda
    değil". A region the vendor could not shoot is filled sensibly when the model is built (symmetry, the matching part,
    the category's usual shape). Rule 19 still binds everything that was shot: nothing visible is invented, and code
    adds no symmetry or repeat to a shot region that the product does not have. Filled regions are recorded as filled
    (not shot) in the model's data.
    (c) **Acceptance**: the work counts as good once the captured models come out as the owner wants them. Each
    product's tape-versus-model size error and a visual judgement are still recorded, with the method's parameters
    frozen before a capture is processed, so that the trend across many products shows (no tuning to one product).
    (d) **AI cost**: no per-product ceiling. The AI picks the model and effort by the product's difficulty. The only
    limit is a technical runaway fuse of 10 USD (owner, same day; whether per product run or per month is to be
    confirmed).
    (e) **Vendor frames on the server**: the owner's position is that the vendor's consent covers keeping them. This is
    not yet reconciled with `OC-12-clo-opinion.md` §4 (NO-GO for vendor storage until its conditions are met); it is
    to be confirmed with the lawyer before any real vendor's frames are kept. The owner's and team's own captures are
    unaffected.
16. **The flow:** add the product, take or upload its photos, the system sorts them and names what is missing, enter
    the measured size, then the model: scan with the phone (matte, organic products) or build from the photos (boxy,
    glossy, mirrored products), with the pre-check proposing which; the model goes to review.

## 3. Answers to the three research questions

1. **Photos/video + dimensions → model with the Claude API and a tool.** Yes for box-like furniture (wardrobe, bed
   base, nightstand, table, TV unit). The pattern that works: the model returns a structured construction plan
   (blueprint), fixed code builds it, renders are compared with the photos, the plan is corrected. Free-form 3D code
   written by a model is not faithful to a specific product (BlenderGym). Soft shapes (sofas) stay block-like; the
   spike measures where the boundary is.
2. **NeRF for reflections.** Partly. Reflection-aware methods (NeRO, Ref-NeRF, Ref-DGS, SSR-GS) recover the geometry
   of glossy objects, but they need 100–200 posed frames around the object and GPU hours. That contradicts the
   capture constraint and the budget. A shiny product is instead built by the photo route, with real PBR materials
   on its shiny parts and an environment map in the editor.
3. **Partial orbit + closing unseen surfaces.** Yes. The angle does not matter; which faces were seen does. Unseen
   flat faces are capped on the planes of the declared box, and a symmetric product's unseen side is mirrored. A
   closed face is a plausible guess, not the real face.

## 4. Engine choice

- **Photo-route builder: pure TypeScript in `packages/scene-engine`.** It reuses the mesh layer of the kitchen
  carcass generator (`extrude.ts` `MeshData`, `facingQuad`, `mergeMeshData`; the box conventions of
  `carcass/mesh.ts`). The worker writes the GLB with gltf-transform, as `buildParametricBox` does.
  - It runs on the live server today (Blender is off there), builds in milliseconds and interprets data only.
  - The same code runs in the browser, so the vendor can see the AI draft at once and correct a door count or a leg
    height alone.
- **Blender stays** for scan conversion (USDZ), scan repair, judge renders and USDZ output.

## 5. Vendor routes

| Route | When | How |
| --- | --- | --- |
| **Photo model** (new) | box-like products; products whose main surface is mirror, chrome, glass or gloss lacquer; Android and web | photos + video frames + dimensions → Claude blueprint → builder |
| **Fixed-product scan** (new mode) | matte, organic shapes (sofa, upholstered chair); LiDAR iPhone | partial orbit, no flip → worker cleans and closes |
| **Full orbit / ready file** (existing) | small products, vendors with a model | unchanged |

**Reflective rule.** Object Capture is not recommended for a product whose main surface reflects. The pre-check sees
this and sends the vendor to the photo route. A product with only a small shiny part (a fabric chair on chrome legs)
may be scanned; the judge recommends the photo route when the shiny region is damaged. A hybrid of a scanned body
with built shiny parts is later work.

## 6. Where Claude acts during capture

Claude never watches the live camera. It acts at three points:

1. **Pre-check** (before shooting, seconds): from 1–2 photos it recommends a route and product-specific preparation.
2. **Leave check** (after shooting, on the phone): from the 8–12 selected frames it reports missing faces and blur
   while the vendor is still next to the product.
3. **Server**: repair strategy, score and note of the result, a specific re-shoot instruction when needed.

Live guidance (too close, too fast, too dark) stays in Apple's capture UI. Claude produces no geometry.

## 7. Lighting and flaw correction

- **Detection:** hard shadow, highlight, colour cast, dark side, hole, melted surface, floater, blurred texture, each
  with the view and region.
- **Photo route:** a colour is sampled from a well-lit region and the part gets one material on all faces, so the
  well-lit side defines the other side. Exposure and white balance are corrected on the front photo.
- **Scan route, three reliable corrections** (code executes, Claude chooses): exposure and white balance; mirroring
  the well-lit half of a symmetric product onto the dark or damaged half; flattening a soft light gradient.
- **Not possible here:** removing a hard-edged shadow or a baked reflection from a scan texture. That needs a
  generative model. The answer is a re-shoot instruction or the photo route.

## 8. Closing unseen faces

- **Photo route:** the model is built closed. Back: flat matte panel in the body colour. Bottom: flat, dark, matte.
- **Scan route:**
  1. align the scan to the declared box;
  2. remove floor, wall and floaters;
  3. find the open boundary loops;
  4. for each unseen face, extend the boundary to that face's plane and cap it;
  5. the cap takes the neighbouring colour (`repair.py` `neighbour_colour`); the bottom is darkened;
  6. the unseen side of a symmetric product is the mirror of the seen side;
  7. gate: new faces lie on a declared plane and the bounds move toward the declared size.
- Claude decides which face is capped and which is mirrored from the category and the frames. Code executes only
  what the analysis permits. A guessed face is marked on the asset.

## 9. Blocking facts in the code

- Finish requires a full orbit: `ObjectCaptureModel.swift` L142 (`userCompletedScanPass`).
- The phone uploads only `model.usdz` and deletes the frames: `ObjectReconstruction.swift` L99, `upload.ts`.
- A partial scan never reaches repair: `pipeline.ts` L135 rejects on scale before the repair checkpoint.
- The repair gate forbids a large added face: `heuristic.ts` `assertRepairQuality` (bounds change ≤ 2 %).
- `AiClient` cannot send images and prices only Haiku: `ai.client.ts` L23, `ai-pricing.ts`.
- The API does not hear a worker job finish; Claude calls can run only in the API.
- Blender is off on the live server (`infra/docker-compose.tunnel.yml`): USDZ input, USDZ output and repair do not
  run there.
- The editor forces metals to non-metallic: `editorMaterial.ts` `editorMetalness`.
- The current capture flow was never verified end to end on a device (D3 failed, D4–D8 not run).

## 10. Work items

Each item: spec → architect review → implementation → review → checks → local commit.

| ID | Work | Needs |
| --- | --- | --- |
| OC-00 | This plan | — |
| **OC-01** | **Spike: photo model, not wired into the product; 3 models × 12–16 products; results → gate G1** | — |
| OC-02 | Blender on the live server (docker CLI + shared temp dir, or Blender in the image; hardening flags) | — |
| OC-03 | Editor environment map: per-material `envMap` on metals only, never `scene.environment` (task 28) | — |
| OC-06a | Baseline device run D3–D8 of the current capture flow | — |
| OC-04 | `AiClient`: image input, per-feature model, second model's prices, capture sub-budget | G1 |
| OC-05 | `CaptureEvidence` table, frame upload in the existing multipart, private storage, retention sweep | — |
| OC-07 | Repair v2: order of the scale check, clean stage, `cap_back`/`cap_side`, good-half mirroring, light correction, new gate | — |
| OC-06 | Mobile: frame selection, fixed-product mode (finish after a partial orbit), against-wall flag, consent line | OC-05 |
| OC-08 | `capture-ai` queue processed in the API: pre-check, leave check, strategy, judge, re-shoot messages | OC-04, 05, 07 |
| OC-09 | Admin and vendor review UI (score, note, before/after) | OC-08 |
| OC-10 | Photo model as a product: job type, vendor UI (live preview, corrections, questions), frames from video in the browser | G1, OC-04, 05, 08 |
| OC-11 | Hybrid route (rules 17, 18): route pre-check in the shoot; a poor scan used as a measurement (size, rough shape, compared with the declared size); the photo model built with it; the judge picks the better of repaired scan and photo model. Builder vocabulary for it: rings, curved bands, woven or perforated panels, rounded volumes | OC-08c, OC-10 |

- **Wave 1 (parallel):** OC-01, OC-02, OC-03, OC-06a. **Wave 2:** OC-04, OC-05, OC-07, then OC-06.
  **Wave 3:** OC-08, then OC-09 and OC-10.
- **G1** (owner): which Claude model, and for which categories the photo route opens.

## 11. Budget and time (estimates; the spike measures them)

- Per product, 3 rounds with 10 photos: Haiku 5.5 ≈ 0.02 USD, Sonnet 5.5 ≈ 0.3–0.5 USD, Opus 5.5 ≈ 0.6–1 USD.
- 200 USD covers roughly 200–300 products a month on Opus, 400–600 on Sonnet.
- Production: `AI_MONTHLY_BUDGET_USD=200`, a capture sub-cap, a per-vendor monthly cap and a per-run cap.
- Photo route: about 2–5 minutes on the server after upload; the vendor's corrections in the browser are instant.
- Scan route: 1–3 min shooting + 3–8 min reconstruction on the phone + 2–3 min on the server.

## 12. Risks and limits

- The photo route may be good only for box-like products. Soft shapes then stay on the scan route.
- Corner coordinates from the model may be too coarse for the front-photo homography.
- `finish()` before a completed pass must be tested on a device. iOS 18 area mode is a separate half-day spike.
- In a room display, neighbouring items touching the product leak into a scan. Cleaning reduces this, not removes it.
- Frames can show people: consent line, EXIF stripped, private storage, timed deletion.
- Live-server work (OC-02 deploy, budget env) needs the owner's go and SSH pane.
- The editor environment map is next to the mirror/glass task (ClickUp `z8tj1h9n52`); this plan touches metals only.

## 13. Sources

- BlenderGym: https://arxiv.org/abs/2504.01786v1
- CAD2Program: https://arxiv.org/html/2412.11892v2
- Zero-to-CAD: https://arxiv.org/abs/2604.24479
- Ref-DGS: https://arxiv.org/abs/2603.07664 · SSR-GS: https://arxiv.org/abs/2603.05152
- Apple area mode (WWDC24): https://developer.apple.com/videos/play/wwdc2024/10107/
- Area-mode reconstruction error thread: https://developer.apple.com/forums/thread/794169
- In repo: `docs/tasks/mobile/M8-research-report.md` §4.1, `M8-00-plan.md` decision 15, `docs/tasks/ai/AI-00-plan.md`
  Part B, `docs/tasks/ai/AI-08-scan-repair.md`.
