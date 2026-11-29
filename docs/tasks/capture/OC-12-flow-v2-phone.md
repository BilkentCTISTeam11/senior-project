# OC-12 capture flow v2: the phone side (as built, 2026-11-26)

This is the phone's part of `OC-12-measured-skeleton.md` §20 (§20.1–20.2), on top of §19's device-test fixes. The server
part (the AI route, the armchair fit template, the server's coverage module) was built separately in `packages/` and
`apps/api/`. Everything here is test stack only (`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`). The sentences are held under
`objectCapture.guided.*` (`PRODUCT_DEPTH_CAPTURE_SENTENCES_RELEASED` stays false).

Thresholds marked *assumption* are set by the device tests (D6).

## 1. AR measure lines (Swift)

**Where.** The pure maths is in `ProductCaptureMeasure.swift` (host-tested). The overlay, the drag and the buttons are in
`ProductDepthCapture.swift` (compile-checked only).

**The lines.**
- When the first box after the tap is found (depth, or the declared box after three Vision misses), three lines go up. They
  start at the box's front-left bottom corner:
  - width along the bottom front edge (product +x);
  - depth along the bottom left edge (to the back);
  - height up the front-left corner.
- Each line has a cm label with one decimal and the locale's separator, and a 44 pt end handle.
- A pan that starts within 32 pt of a handle moves that end along its own line. The end goes to the line's point nearest the
  finger's ray, from `unprojectPoint` at depths 0 and 1. The length is clamped to 5 cm–3× the measured length and rounded to
  1 mm.
- The lines start at the measured (LiDAR) size, always (device test 2). A typed size is shown beside each label as a
  reference only ("G 38,0 cm (formda 50,0)"), never applied. They follow the re-found box until the vendor first drags an
  end; after that they stay where they are.

**The buttons.** "Yeniden ölç" and "Doğru" are a row above the two §19 rows. Their title size is the rows' size, lowered
only when the longer labels need it (`productCaptureRowFontSize`, host-tested at 320 pt and AX5).

**"Doğru".**
- The lengths become `header.declared`, with `sizeConfirmed = true`, and the lines go.
- JS gets `{action: "sizeConfirmed", size}`. Signals then carry `measure: "confirmed"` and `box.source: "confirmed"`.
- From then on, the box in use is locked (device test 2): the lines' box with the confirmed lengths, frozen in the world
  frame. The live box is only used for framing and is logged.
- The manifest's `box.source` is `"confirmed"`, and the draft keeps `sizeConfirmed` for a resume.

**"Yeniden ölç".** Clears the box. The next box puts the lines up again.

**While the lines are up.**
- No still is taken: the native shutter is disabled, `captureStill` rejects NOT_READY, and JS's prompt `measure` is never
  ready.
- A tap re-picks the product and measures again. A confirmed size survives a tap and an ARKit retry.

**The §19 size question.** `declaredDifference` is no longer sent to JS (the AR lines are always available). The `box`
diagnostics line keeps the differences.

## 2. Templates

- `armchair` is added to `PRODUCT_CAPTURE_TEMPLATES` (`depthCapture.ts`) and to `ProductCaptureVocabulary.templates`.
- In `shotPlan.ts`:
  - `TEMPLATE_PARTS` gives each template its parts by role, with the sides each lies on (as `templates.ts`). The armchair
    has leg, seat, cushion, back and arm.
  - The armchair also has views and material parts.

**The form** no longer asks for a template.
- It shows a note, optional sizes (only the lines' starting value), the wall and bottom flags, and one free hint.
- The hint is stored under the key `product`, the key the server's AI request reader names.
- The capture starts with the placeholder template `armchair`, with `templateConfirmed: false` in the header and draft.
- `bottomVisible` now defaults to false. With it on, the stop rule needs a view from 15° below the box centre.

## 3. The AI names the product

- `captureAi.ts` holds the strict parsers and the two requests (multipart: `request` first, then `images`). It has client
  deadlines of 5 s and 4 s that also cover reading the body. It reports codes: the server's code, `NETWORK`, `TIMEOUT`,
  `HTTP_ERROR` or `INVALID_RESPONSE`.
- **The crop.** The native `prepareProductCaptureAiImage(index)` runs on the writer queue (`ProductCaptureAiImage.swift`,
  host-tested including a real CoreImage encode).
  - It takes the stored still and its mask.
  - It crops to the mask's bounding box plus 10 % of the box per side. CLO row (c) allows only images cropped to the
    product, so a still with no mask or an empty one is **refused** with `NO_MASK` (never the whole frame; review fix).
  - JS sends only stills whose `captureProductStill` result says `mask: true`. `recognise` takes the masked counting
    views (one or two; the server takes 1–2). With none, or for a later still without a mask, no call is made: the
    diagnostics log `code: NO_MASK`, the chips (plain "Ürün tipini seç") or the rules decide, and it is not a guide
    failure. A native `NO_MASK` refusal is not a failure either.
  - It turns the image upright from the still's pose: the world's up in the camera, in quarter turns.
  - It scales to 768 px on the long side (never enlarged), as a JPEG.
  - The file is `NNN.ai.jpg` in the capture folder. It is removed when the host releases the folder, and it is never listed
    for the skeleton route.
- **The flow.**
  - After the first two view stills that count (front, then three-quarter −45°/20°), the phone calls `recognise`.
  - The answer shows as one line in the native host, e.g. "Berjer: ayak, oturak, minder, sırt, kolçak", with
    "Onayla" / "Değiştir". These are new generic choice buttons: JS sends `choices` with the line, and taps come back as
    `{action: "choice", id}`.
  - "Onayla" calls the new native `setProductCaptureTemplate`, which sets the header's `templateId` and
    `templateConfirmed`.
  - "Değiştir" shows the chips: the four templates and "Başka bir ürün".
- **`none`.**
  - At once the line says the measured route cannot model it. No more stills are taken: the controller leaves its
    shooting phase.
  - It offers "Fotoğrafla tara" and "Değiştir". "Fotoğrafla tara" ends the capture as **paused** through the new
    `endProductCapture('paused')` (review fix), so its stills, and a resumed draft's earlier ones, stay as a draft the
    vendor can resume or delete. The line says "Fotoğraflı yola geçiliyor; bu çekim taslak olarak saklandı", and the
    screen shows §19's "another product" note pointing to "Ürününü 3D tara".
- **Errors.** Any error, timeout or missing native function shows the chips with "Yapay zekâya ulaşılamadı; ürün tipini
  sen seç". A 401, 403 or 404, or `AI_BUDGET`, also turns the AI off for the rest of the capture.
- **Not measured.** A capture whose manifest says `templateConfirmed: false` is not measured (no skeleton request), and a
  line says so. A manifest from before §20 has no flag and is measured as before.

## 4. Adaptive shots

`coverage.ts` is pure and tested on synthetic poses. It is the phone's own copy of the rules: the phone does not depend on
`packages/photo-model`.

**A side counts as seen** when all of these hold:
- sharpness ≥ `MIN_SHARPNESS`, and the AI did not judge the still blurred;
- the still's own mask margin is > 0, now returned by `captureProductStill`;
- the centre→camera direction is within 50° of the side's outward normal;
- the distance to the box centre is 0.5–2.5 m.

**The bottom** counts only with "bottom visible", from an elevation ≤ −15°.

**Size consistency.** The last 3 counting stills' raw depth boxes are within 3 % per axis. `measuredSize` is returned with
each still and is never the confirmed size. With a confirmed size, consistency is only reported.

**A new world frame (review fix).** The signals carry the host's ARKit session number (`segment`). When it changes
("Tekrar dene" after a failure), JS drops the old box, takes the earlier stills out of the size window and never poses a
still not yet posed against the new box. JS's box is always the host's: a signal without a box (a retry, a tap,
"Yeniden ölç") clears it, so a still taken then is not posed against an old box.

**Parts.**
- A part counts as seen when the AI saw it in a counting still.
- Offline, a part counts when every one of its template sides that the capture requires is seen in stills the AI did not
  judge. Once the AI is off for the capture, the sides of stills it judged sharp count too (review fix). A still whose
  guide answer is still out is never offline evidence.
- The parts are the AI's named parts, or the template's after a chip.

**The stop rule.**
- Stop when every required side is seen, the size is ready, every part is seen, and at least 4 view stills count.
- The cap is 24 stills, blurred ones included, also before the template is confirmed (review fix). At the cap the
  missing sides are labelled.
- An appended or resumed capture never ends before one new still.

**The next request.**
- After a blurred still: the same view, with "bulanık çıktı; biraz daha sabit tut".
- Else the missing horizontal side nearest the camera's azimuth, then the top, then the bottom, then a missing part.
- Side views aim inside their cones and at most 2.3 m away (`ShotStep.maxDistance`), so a still taken at the aim counts.

**The guide call.**
- `GuidedController` no longer walks a fixed plan. After each counting still, once the template is confirmed, it calls
  `guide` with one crop, the coverage, the parts and the product name.
- The auto-shutter waits for the answer, at most 4 s. The rules' next request stands meanwhile.
- An answer in time applies its blur and parts judgement and its `next`, but only if `next` names a missing required side
  or a missing part. A late or stale answer is dropped.
- While the answer is out the capture never ends, neither by the stop rule nor by the cap (review fix). The stop rule is
  checked again when the answer comes (a still judged blurred asks for the same view again), when the call fails, or when
  its 4 s run out (checked on the next signal; the rules then decide).
- After 2 failures in a row the capture stops calling `guide`.

**"Çekilmedi"** skips the current side or part. The side is no longer required and is labelled through the existing
`setProductCaptureNotShot` and the new `setProductCaptureUnseen`.

**Auto-finish.** When the stop rule holds, JS calls `endProductCapture('finished')`. A host without that function leaves
the line "Plan tamam: Bitir'e bas".

**Resume.** A draft's stills get their poses from their transforms once the box is found again; the world frame is the
draft's after relocalisation. A draft past its opening with an unconfirmed template is named again at once.

**Diagnostics (§19 d).**
- Each AI call logs `{event: "ai", kind, ok, ms, usd | code, template}`. It never logs an image, an answer text or a
  reason.
- The native whitelists add:
  - the events `ai`, `measure` and `template`;
  - the keys `kind`, `ok`, `ms`, `usd` (7 decimals), `template`, `measureAction`, `axis` and `confirmed*`;
  - the prompts `measure`, `blurred`, `recognising`, `proposal`, `choose_template`, `no_template` and `finishing`;
  - side step ids, and part ids for every AI role;
  - `boxSource: confirmed`.

## 5. The contract with the server side (0757d91e; read, not edited)

The phone matches `packages/photo-model/src/fit/capture-ai.ts`. Its parser tests read the shared fixtures
`capture-ai-recognise.json`, `capture-ai-guide.json` and `capture-ai.invalid.json`; every invalid case is refused on the
phone too.

**The request.**
- The field `request` holds JSON with `kind` and `locale` (`tr` or `en`, from the app language).
- `recognise` also sends `hints`. The keys are `a-z_` (up to 32), the values one line of 1–200 characters, at most 8;
  others are dropped.
- `confirmedSize` is in metres, 0.05–5 m per axis. It is **left out** when no size was confirmed: the committed reader
  refuses `null` (`sizeOf(null)` fails), although the brief said `| null`.
- `guide` sends `coverage {sidesSeen, partsSeen}`, `parts` and, once the AI has named the product, `product`. The server
  takes `product` as optional, so it is absent when the template came from a chip after a failed name call.
- The field `images` holds JPEGs, 768 px on the long side (the server allows 1024 px and 1 MB).

**The answers.**
- They are read strictly, as the server reads them: exact keys.
- `next` is null, `{side, reason}` or `{part, reason}`, with the reason 1–120 characters. It becomes the answer's `reason`.
- The recognise product and reason are one-line, non-empty strings.

**Errors.** Every error status turns into its code and the chips or the rules. The phone's one-line reader also refuses
the bidi controls U+202A–202E and U+2066–2069 (review fix, as the server's).
- 401, 403 (`AI_NOT_OPEN`, or the consent), 404 and `AI_BUDGET` stop the AI for the rest of the capture.
- 400, 413, 429, 502, 503 `AI_UNAVAILABLE` and 504 do not.

**The manifest** gains `templateConfirmed`, `sizeConfirmed` and `box.source`. Both readers drop unknown keys. The phone's
reader keeps the two flags when they are booleans.

**Frame targets** keep the shared closed list. Left and right are `side`, the top is `top`, and the back and the bottom are
`manual`. The back and the bottom have no not-shot target, so they are labelled only through `declaredUnseen`.

## 6. Known gaps

- The overlay drawing, the drag's screen ray, the choice buttons and the crop on a real still are compile-checked only
  (device build). Only the pure maths and the CoreImage crop run on the host.
- The lines follow the live box until the first drag. If Vision's box jitters, the lines jitter until the vendor touches a
  handle.
- After a resume, "Tekrar dene" or a new tap, the confirmed size is locked onto the first live box found, re-sized about
  that box's footprint centre. It is not anchored at the lines' corner, because the lines are not up then.
- A resumed capture's per-still AI judgements are not stored, so its earlier stills count by the offline part rule only.
- A draft left by "Fotoğrafla tara" stays in the list until the vendor deletes it; resuming it asks for the template again.
- A capture capped before its template was confirmed is not measured (its manifest says `templateConfirmed: false`).
  A 24th still that completes the opening ends the capture at the cap without the name call (a choice: the cap wins).
- A manual press while a guide answer is out stores a still that gets no guide call of its own (the rules judge it);
  the answer that is out still decides the earlier still.
- The host's `segment` in the signals, `endProductCapture('paused')` and the `NO_MASK` refusal are compile-checked
  (device build) and source-checked in jest only; the host test covers the crop's refusal.

## 7. The next device test should look at

1. Do the lines stand on the armchair's edges, and does dragging an end feel 1:1? Read the `measure` lines.
2. The `ai` lines: `ms` and `usd` per call, and how often `guide` answers within 4 s.
3. Whether the stop rule ends a real armchair capture before the cap, and which side stays missing.
4. Whether the 768 px crops are upright and hold the whole product. They are in the capture folder only while it runs.
   How often a still has no mask (`code: NO_MASK` lines) and so goes without the AI.
5. "Tekrar dene" mid-capture: the box is found again and the size window starts again (no finish on old-world boxes).
6. "Fotoğrafla tara" leaves a paused draft in the list, with its stills.

## Device test 2 (2026-11-26)

Source: the owner's diagnostics file `2026-11-26.jsonl`, 1119 lines, no images. The phone build was HEAD 90869518.

### Evidence

- **R1, the AI.** All three `ai` lines (one recognise, two guide) are `code: NETWORK` after 18–35 ms. The API log has no
  `/product-captures/ai`, `/skeleton` or `/submit` request. Auth refresh, `vendor/me` and `users/me` do arrive.
- **R2, the box after "Doğru".** The confirm was at 20:47:50, 0.50×0.60×1.01 m. After it, the `box` lines (the live box,
  `boxSource: "depth"`) keep changing: width×depth 0.38×0.51 → 0.10×0.34 → 0.44×0.23 → 0.33×0.09 → 0.81×0.30 m. The height
  stays about 0.96 m, the centre moves about 0.15 m, and `disagrees: true` throughout. Of the 125 prompts, 28 were right,
  24 back, 20 closer and 19 left: the direction flipped back and forth. The owner pressed the shutter by hand in the end.
- **R3, the measure lines.** The two `measure start` boxes were 0.46×0.34×0.69 m and 0.38×0.50×0.97 m. Both confirms were
  exactly the form's 50×60×101 cm, and the file has no `drag` line. So the lines started at the typed size and were
  confirmed untouched. The vendor did not drag them to the form's size.

### Causes

- **R1, facts (from the installed source).**
  - `expo` 57.0.26 `src/winter/runtime.native.ts` replaces the global `fetch` with `expo/fetch`. The exception is when
    `EXPO_PUBLIC_USE_RN_FETCH` is `1` or `true`.
  - The app loads that runtime: `expo-router/entry` → `renderRootComponent` → `expo` → `Expo.fx` → `winter`.
  - `expo/fetch`'s `convertFormDataAsync` throws `Unsupported FormDataPart implementation` on a React Native `{uri, name,
    type}` part. Its comment says so: "`uri` is not supported for React Native's FormData". The jest test calls that very
    function.
  - `captureAi.ts` and `skeletonRequest.ts` used the global `fetch` with such parts. The uploads that work (`upload.ts`,
    `evidenceUpload.ts`) use XMLHttpRequest.
- **R1, assumption.** The device build did not set `EXPO_PUBLIC_USE_RN_FETCH`. It is not in `app.config.ts`, and `.env`
  was not read. So this is what failed on the phone: every call rejected before sending, which fits NETWORK after 18–35 ms
  and no request in the API log.
- **R2.** After "Doğru" the box in use was the live box re-sized about its own centre and turn. The azimuth, the distance
  target and the coverage poses all followed the live box's jumps. On top of that, the gates had no margin, so a pose at a
  tolerance edge flipped the prompt.
- **R3.** `productCaptureMeasureStart` preferred the typed size.

### Changes

1. **XMLHttpRequest for the guided capture's POSTs** (`xhrPost.ts`).
   - It sets open, timeout and the Authorization header. It does not set a Content-Type, so React Native supplies the
     boundary.
   - Text fields go first, then the `{uri, name, type}` files.
   - It handles onload, onerror, ontimeout and onabort. Our own deadline (5 s, 4 s or 60 s) settles TIMEOUT and then
     aborts.
   - It is used by the AI calls (`captureAi.ts`) and by `requestSkeleton`, `requestSkeletonResult` and `submitCapture`. The
     parsers, codes and contracts are unchanged; an abort that is not our deadline reads NETWORK.
   - Errors carry a `detail` for the diagnostics:
     - a network error: the native error text;
     - a timeout: `deadline N ms`;
     - an HTTP error: `HTTP <status>`.
   - The detail is one line of at most 120 characters, with `<url>` and `<token>` put in place of a URL or a bearer token.
     It never holds a body. The host checks it again (`.detail` kind).
   - The `ai` line adds `status` and `detail`. The skeleton and submit requests write `event: "request"` lines. These go
     to the last capture's day file once the host has closed, only when that capture had diagnostics.
2. **The box is locked at "Doğru"** (`ProductCaptureBoxLock`, host-tested with the replayed jumps).
   - The lock is the lines' box with the confirmed lengths: their corner, their turn and their floor.
   - It is used for the signals' `box` (with `source: "confirmed"`), pose and aim, for the stills' box centre and for the
     manifest's `box`.
   - The live box goes to Vision and the mask, and is sent as `liveBox`. The host also sends `camera`, the world position.
   - Native logs: `measure` with `measureAction: "lock"`, and the `box` line with the live and the locked centres.
   - JS keeps its own copy. It locks the first box after the confirm and poses the camera against it from `camera`, so a
     host that still sent a jumping `box` would be steady too. The lock ends when the host reports no box (a new tap,
     "Tekrar dene"); the next box is then locked with the confirmed size.
   - After a resume, a retry or a tap, the host locks the first box found again. If that box is the three-miss typed-size
     stand-in, the first depth box replaces it, once.
3. **Hysteresis** (`guidance.ts`).
   - A pose gate enters at its tolerance and leaves only past a margin:
     - azimuth and elevation enter at ±10° and leave at ±15°;
     - distance enters at ±10 cm and leaves at ±20 cm;
     - a close-up's band widens by 5 cm a side.
   - A direction prompt shows for at least 1.5 s before another direction replaces it. Anything else is shown at once:
     `hold`, a precondition, or the shutter's own keys.
   - Prompt lines now carry `azimuth`, `elevation`, `distance`, `targetAzimuth`, `targetElevation`, `targetDistance` and
     `why`.
4. **The 20 s fallback.**
   - The count runs only while the vendor is being directed. It pauses while the tracking or the light fails, while there
     is no box, while the measure lines are up or a question is asked, and while a still or a guide answer is out.
   - After 20 s of that, the line says "…: buradan çek". The pose gates are waived, and the auto-shutter fires once the
     framing, aim and sharpness pass; a manual press works as always.
   - The still counts only for what its pose shows. A view still is labelled `manual`, because its pose does not show the
     target; the server only checks a target against the role and fits by the poses.
   - Its request then goes after the other missing ones (`tried`), so the loop moves on. If everything left has been
     tried, it repeats until the 24-still cap.
5. **Reasoned prompts.**
   - The line's first clause says why the target is asked: "Sağ yan henüz yok", "Arka görünmedi", "Kolçak yakın plan eksik",
     "Önden başlıyoruz", "Ölçü için bir görünüm daha" or "Son kare sayılmadı".
   - The sentences are tr/en, held under `objectCapture.guided.why.*` and `prompts.shoot_here`.
   - The shutter's own lines have no clause: "Çekiliyor", "Kaydedildi", "Bulanık çıktı…" and the failed still's line.
     Otherwise they would name the next target.
6. **R3.**
   - The lines always start at the LiDAR box. The form's size, when typed, is shown beside each length as `(formda 50,0)`
     (`native.measureTyped`).
   - Exception: when the depth finds no box, the three-miss fallback box is the typed size, so the lines start there. It is
     then the only measure there is.

### Decisions and known gaps

- The fallback fires the auto-shutter rather than waiting for a press. The lock is anchored at the lines' corner. JS keeps
  its own lock as well as the host's.
- `objectCapture.guided.sides.*`, `steps.*` and `partRequest` are no longer used by the line. They stay in the locales
  (held, unread).
- The 1.5 s hold starts again when a precondition prompt (for example `tracking`) comes between two directions.
- The host's wiring is compile-checked only (device build): the lock, `liveBox` and `camera`, the reference label and the
  after-capture writer. The lock's maths and the diagnostics rules are host-tested.

### What the next test should look at

1. After "Doğru": the `measure lock` line. Then check that the prompt lines' `azimuth` and `distance` change only as the
   phone moves, and that they never jump while it is still.
2. The `ai` lines are `ok: true` with `ms` and `usd`. Failures show `status` and `detail`, and the API log shows
   `/product-captures/ai`. The `request` lines are there for the skeleton and the submit.
3. How often "buradan çek" comes, and for which side. Its still's `why` and the next request.
4. Whether 1.5 s of hold and ±15°/±20 cm feel calm without making the vendor overshoot.
5. Whether the measure lines start on the LiDAR box with the form's size beside them, and whether a drag then sets the
   confirmed size.
6. The live box's yaw is not logged (the replay's turns are an *assumption*). If the lock looks wrong, add it to the `box`
   line.

## Flow v3 (OC-12 §21, 2026-11-27): faces from the photo, turning the product, the dial, the card

The phone's part of `OC-12-measured-skeleton.md` §21.2, §21.3 and §21.5, on top of device test 3 (0e297abc). The server part
(the AI contract with faces, the manifest's optional fields, the fusion ICP, `estimatedSides`) was built at the same time in
`packages/` and `apps/api/`; the phone reads the same shared fixtures. Test stack only, sentences held as before.

### Device test 3: "the front still was not counted"

- The phone did count it. Evidence (`diag-0046/2026-11-26.jsonl`, 21:40:55): the front still was stored with `mask: true`,
  sharpness 1975, at azimuth 1.8°, elevation 24°, 1.45 m from the locked box. The opening then moved on to `three_quarter`, and
  for the rest of the session no prompt asked for `front` again (the rules ask for the missing side nearest the camera, and the
  camera stayed between −16° and +36°).
- "Önü çekilmedi" on the card came from the server's `unseen`, a fit of a world-frame cloud smeared by the turning product
  (§21.1).
- What v3 could still lose, and its tests now guard (`objectCaptureFaces.test.tsx`, "the first still counts"):
  - the first still is the turn's reference (yaw 0, accepted), not "no alignment";
  - it is labelled at once (the phone's estimate), and the label reaches its manifest frame;
  - the opening's two stills get their faces from the name call's `faces` (no guide call is ever made for them).

### Labels (§21.2)

- `coverage.ts` `stillLabel`: the AI's face when its confidence is at least 0.6 (and it is not `unknown`); else the phone's
  estimate; else `unknown`.
  - `phoneFace` gives the top from 50° elevation, else the quarter of the azimuth: front within ±45°, right 45–135°, and so on.
  - In turn mode the azimuth is the product frame's; in walk mode it is the world azimuth to the locked box.
- The label is written to the manifest frame by the new native `setProductCaptureFrameLabel(index, face, confidence | null)`.
  - It is written at once, then again when the AI's face replaces it.
  - The AI's label carries `faceConfidence`; the phone's has none (capture.ts: a confidence only with a face).
  - A resumed draft keeps the AI's labels.
- `sidesOfStill` counts by the label. A still must count (sharp, not blurred), its mask must be inside the frame and, with a
  pose, it must stand 0.5–2.5 m away. Then:
  - no AI label: the cone test's sides (the phone's estimate is the cone's own side);
  - an AI label: the cone's sides when they include it (a three-quarter still shows two); the label alone when the azimuth is
    unknown or the AI is sure (≥ 0.8); nothing when a less sure label disagrees.
- `manual` is gone for view stills. The 20 s fallback and a manual press keep the request's target. The back and the bottom,
  which the shared vocabulary has no target for, are `side` (a decision). The server reads a target only against the role;
  `face` says which side the still shows. Their "not shot" stays `declaredUnseen` only.

### Walk or turn (§21.3)

- **The choice.** After "Doğru", a v3 host (its signals carry `turnMode`) gets three choice buttons under the line:
  "İkisi" (the default, first), "Etrafında dolaşacağım" and "Ürünü çevireceğim".
  - They stay until a tap or the end of the opening.
  - The shutter does not wait for them.
  - A tap calls the new native `setProductCaptureTurnMode`. Walking stops the tracking. Only a change to or from walking
    starts it again; "İkisi" → "Ürünü çevireceğim" after the first still keeps the reference.
- **The ICP** (`ProductCaptureTurn.swift`, pure, host-tested).
  - The product's masked LiDAR points, above the floor and within the seed radius of the turned box, are thinned to one point
    per 2 cm cell. Each point keeps its cell's highest point.
  - A 2D rigid ICP over yaw and shift aligns them to the reference, about the locked box centre.
  - The starts are the previous yaw, then every 5° within ±120° of it, scored on 200 points. The best 3 are refined, at most
    30 iterations each, with pairs within 4 cm.
  - Accepted when the RMS is ≤ 2 cm, at least 60 % of points are inliers (≤ 3 cm) and the step is ≤ 120°.
- **Deviations, both needed by the synthetic test.**
  - **Heights.** A pair needs heights within 8 cm. A filled, near-square footprint repeats every 90°, so the back's top must
    never pair with the seat.
  - **The reference.** It is the first still's points plus those of each accepted still, moved into its frame. From a fixed
    phone the stills at 150° and 230° see almost nothing of the first still's surfaces.
- **Live tracking** (otherwise every turned still would be a 20 s fallback).
  - Each Vision pass (every 0.5 s) aligns too. An accepted turn moves the box in use: same size and floor, its yaw and centre
    follow the product. So the auto-shutter's azimuth gate passes when the vendor has turned the product far enough.
  - The still's own alignment is the recorded one: frame `productYaw` (radians, accepted only), `captureProductStill`'s `turn`,
    and the `still` line's `turnYaw`, `turnRms`, `turnInliers`, `turnIterations` and `turnAccepted`.
  - The manifest's `box` is the box as locked, never the turned one.
- **JS.**
  - The signals carry `turn {yaw, shiftX, shiftZ, lost, reference}`. JS turns its own copy of the lock with it.
  - A still is posed against the lock turned by its own accepted alignment.
  - A refused alignment leaves its azimuth unknown; the AI's face decides. Turn tracking never falls back to the world azimuth.
- **Prompts.** With a v3 host and a direction round the product:
  - turn: "Ürünü sola çevir: sağ yanı henüz yok", "Ürünü bize arkasını dönecek kadar çevir: arkası henüz yok";
  - İkisi: "Sağ yanı henüz yok: etrafından dolaş ya da ürünü sola çevir".
  - The direction comes from the azimuth error: the camera should go right means the product turns left.
  - Walk mode, an older host, distance and height prompts, the hysteresis and the 20 s "Buradan çek" are unchanged.
  - tr/en under `objectCapture.guided.turn.*`.
- **The dial.** `ProductCaptureDialView`: four wedges round the top's disc, the front at the bottom.
  - JS sends `dial {front…top: seen | missing | off, label}` with every line: filled, outlined, faint dashed.
  - One accessibility element; JS writes its label ("Görülen yanlar: ön. Eksik: sağ, sol, üst.").

### The card (§21.5)

- Title "Ölçülerinden şablon modeli kuruldu", then "<template> şablonu, N kare" (the manifest's template and frame count).
- Then the line "Ürünü yapay zekâ adlandırdı ve çekimi yönlendirdi. Şekil, ölçülen boyuta uydurulan şablondur; üretilmiş bir
  3D model değildir."
- "Gerçek ölçekte önizle" is always shown after a done result.
  - Enabled with a model.
  - Disabled without one, its reason below it and as the hint: "Şablon bu ölçülere uymadı: ekibimiz bakacak" (template
    mismatch) or "Önizleme için yeterli kare hizalanamadı".
- `estimatedSides` read "Önü görüldü, geometrisi tahmini". They are never a photo request.
- The parser keeps `alignedFrames`, `droppedFrames` and `estimatedSides` by the server's rules: a present key must be valid;
  no bottom; no side in both lists.

### Diagnostics (§21.6)

- The `ai` lines add the answer's data. Never the product name or the hint.
  - recognise: `template`, `parts` (joined), `confidence`, `faces`, `faceConfidences`;
  - guide: `parts` (seen), `face`, `faceYaw`, `faceConfidence`;
  - both: `aiReason`, the first 120 characters of the model's reason, trimmed, left out if it holds a URL or a bearer token.
- A new JS `label` line: `frame`, `face`, `labelSource`, `faceConfidence`.
- Native: `turnMode` lines and the still's turn fields.
- The native whitelist adds the kinds `list` and `numbers` and these keys. JS lines may have 16 fields.

### Tests changed (intended)

- `objectCaptureDeviceTest2` (fallback target `front`, not `manual`);
- `objectCaptureCoverage` (back/bottom target `side`);
- `objectCaptureGuidance` (signals carry `turnMode`/`turn`);
- `objectCaptureGuided`: the fakes carry neutral faces; `lastLine` drops the dial; the AI-line keys, the whitelist lists, the
  back's target;
- `objectCaptureAi` (faces, `imageCount`, one-face fakes);
- `objectCaptureSkeletonScreen` (the disabled preview with its reason);
- the Swift JS-line field limit case.

### Known gaps

- Compile-checked only (device build): the host's wiring of the ICP (Vision pass, still, signals), the dial view, the two new
  native functions and the label writes into the draft.
- Only the ICP maths, the floor points, the record's `productYaw`, the label record and the diagnostics lines run on the host.
- The synthetic turning armchair ignores Vision's mask errors and LiDAR's edge noise. Whether 60 % inliers hold on a real
  bergère turned by hand is for device test 4: read the `still` lines' `turnInliers` and `turnRms`.
- The live alignment costs a few ms per Vision pass on the host build; it is not measured on the phone.
- After a resume, a retry or a new tap the turn starts again from a new reference. Earlier frames' `productYaw` refer to the
  old lock; the server's fusion only uses it as a start.
- The top view still asks for azimuth 0. In turn mode the vendor turns the front back to the phone for it.
- A recognise answer's faces apply to the masked counting views it was sent, in order. A still without a mask gets no AI face.
- "Önizleme için yeterli kare hizalanamadı" cannot show today: a done, matching result always carries a model, and too few
  aligned frames is `failed` at `measured`, where the card shows no button. The owner decides whether a failed fusion should
  show it.
- A back asked straight after the front needs a 180° turn. If the live alignment drops mid-turn (hands in the mask), the 120°
  step limit refuses every later alignment until the product is back within range; the still then goes by the 20 s fallback
  and the AI's face. Device test 4 should read the `still` lines' `turnAccepted` for that.

## § Flow v3 review fixes (2026-11-27)

The phone side of the independent review of flow v3 (0cfb49f0, 72e47efa, 9be17ede). The server side (the reader of the same
contract, the fusion) was done at the same time in `packages/` and `apps/api/`; the phone was tested against the shared
fixtures as that agent updated them (`capture-manifest-v2.json` with `captureMode: "both"`, a frame with `turnEpoch` 0 and
`productShift`; the `.invalid.json` cases for the three keys).

### The shared contract (manifest v2, all optional)

- Top level `captureMode`: `"walk" | "turn" | "both"`, the vendor's start choice ("both" when not chosen). The draft keeps
  it; a resume and an append restore it (native `turnMode` and JS `turnMode`).
- Frame `turnEpoch` (integer ≥ 0), written only while the turn is tracked ("turn" or "both"). A new epoch starts whenever
  the tracker restarts its reference: a retry, a new tap, "Yeniden ölç", a mode change to or from walking, a resume and an
  append (one past the highest epoch stored). The number moves on only once a still used it. A still is stamped with the
  epoch when it is requested, so a still written across a restart keeps the epoch its yaw belongs to.
- Frame `productYaw` (radians, relative to the first still of its epoch) and `productShift` ([x, z] m, the tracker's
  floor-plane shift, same convention), only from an accepted, not ambiguous alignment.
- A `"walk"` manifest carries none of the three frame keys: a still shot under "İkisi" before the vendor tapped
  "Etrafında dolaşacağım" keeps them in the draft (its epoch), not in the manifest.
- JS parser parity: `depthCapture.ts` keeps the three keys (a present key must be valid, as the server reads them), so the
  skeleton and submit requests, which post the parsed manifest, carry them.

### Per finding

- **2 (blocker).** Native writes `captureMode` and `turnEpoch`; `productYaw`/`productShift` only in "turn"/"both" and only
  from an accepted alignment (`productCaptureTurnRecord`). Host tests: the manifest block ("captureMode by default", "walk: no
  turn fields", "the draft keeps the choice", "a resume starts a new epoch"); jest "2: the parser keeps captureMode, turnEpoch
  and productShift".
- **3.** Epochs as above. On a resume, a still that carries `turnEpoch` (or an older draft's `productYaw`) keeps its stored
  label (an AI one as before; a phone one as `storedFace`, which counts alone) and is never posed against the new lock. Walk
  stills (no epoch) are posed in the relocalised world frame as before. Jest "3/7: a capture resumed mid-turn keeps its
  earlier epoch's labels and coverage, and the start choice".
- **4.** `ProductCaptureTurn.swift`:
  - The outline gate. A still's outline cells (a cell with an empty 4-neighbour) must lie on the reference (within 3 cm, a
    like height) for at least 75 %, besides the RMS and the all-cells share. On the synthetic data the true poses give
    0.97–1.00; a filled 0.8 m ottoman top 29° off keeps 88 % of all cells (the old gates accepted it) but 54 % of its
    outline.
  - The half-turn check. After an accepted answer, yaw + 180° is refined too (from the same shift and from the one that
    keeps the matched points' centre). When it passes the same gates and scores within 0.05 of the answer (inlier and
    outline shares), the alignment is `ambiguous` and not accepted. The tracker keeps its turn and is lost; no
    `productYaw`; the azimuth is unknown and the AI's face decides.
  - New fields: `outline` and `ambiguous` in the still's `turn`; `turnOutline`, `turnAmbiguous` and `turnEpoch` on the `still`
    line (whitelisted).
  - Host tests: "29° off is rejected by its outline" (with "the old gates pass 29° off"), "a 180°-symmetric footprint is
    ambiguous, not flipped", and the armchair sequence is never ambiguous. Jest "4: an ambiguous alignment … the AI's face
    decides".
- **5.** A refused (or ambiguous) still alignment poses its still against the last accepted turn (JS `lastAccepted`, from
  accepted stills and live signals that are not lost; cleared with the lock), never the refused one; its azimuth stays
  unknown. Jest "5: a still whose alignment was refused is posed against the last accepted turn".
- **7.** Covered with 3: `captureMode` in the draft, restored by the host and by `draftRunning`. The choice is not offered
  again.
- **8.** `previewState`: no model with a matching template gives "Önizleme için yeterli kare hizalanamadı" only when
  `alignedFrames` < 3, else the neutral "Önizleme şu an hazırlanamadı" / "The preview could not be prepared right now"
  (`objectCapture.skeleton.previewWhy.notReady`, held with the other skeleton sentences). Intended test changes: the
  `objectCaptureFaces` preview-state case and `objectCaptureSkeletonScreen` "no model" (the fixture has 6 aligned frames).
- **9.** Both halves. The controller records every label it decides (`frameLabels`). After a finished capture the screen
  waits for AI calls still in flight (`settled`, at most `GUIDE_WAIT_MS`, 4 s), then the skeleton and submit requests carry the
  labels (`manifestWithLabels`; an append's run adds to them). A late face that changes the coverage calls `onProgress`, and,
  while shooting with no other answer out, `advance` (it can end the capture). The stored manifest itself still holds the
  label the host last took. Jest "9: a face that comes after the host ended is kept for the request …" and "9: a late face
  that completes the coverage while shooting ends the capture".
- **10.** `diagnosticsDetail` also replaces bare host names, IPv4 addresses and `localhost` (with a port or a path) by
  `<host>`. "status 0", "deadline N ms" and "HTTP 502" stay. Jest "10: the diagnostics detail scrubs bare host names".

### Decisions and gaps

- **Safe default (coordinator, 2026-11-27; the owner may change it).** A footprint that repeats every 180° at one height (a
  box cabinet, a table, a square ottoman) is ambiguous on every alignment, also when it does not turn (host check "a static
  symmetric cabinet is ambiguous"). An ambiguous alignment must not degrade walking:
  - in "walk" and "both" it falls back to the walk assumption: the still's phone estimate and the prompts use the world
    azimuth to the locked box (the host's live `turn` carries `ambiguous`; the tracker keeps it until the next accepted turn);
  - in "turn" it stays unknown (the AI's face decides), and the box does not follow the product, so the prompts fall back to
    the 20 s "Buradan çek";
  - `productYaw` / `productShift` are never written for it, in any mode.
  - Jest: "follow-up: a static symmetric cabinet walked under 'İkisi' gets every side from the world azimuth offline and stops
    normally" and "follow-up: the same cabinet in 'turn' mode stays unknown".
  - A symmetric product really turned under "İkisi" is then read as not turned (its phone labels may be wrong by half a turn;
    an AI face of 0.8 or more still overrides the geometry).
- Only a 180° rival is checked. A 90° repeat relies on the outline gate and the step limit.
- The half-turn check adds two ICP refinements to every accepted alignment, live passes included (every 0.5 s); not
  measured on the phone.
- An older draft's frame with `productYaw` and no `turnEpoch` counts as epoch 0 (a resume starts at 1).
- The 75 % outline gate is set from synthetic data, which has no Vision mask errors and no LiDAR edge noise; outline cells
  are the noisiest. Device test 4 should read the `still` lines' `turnOutline` next to `turnInliers`.
- Only compile-checked (device build): the host's wiring of the epoch (stamping, the bump at a restart, the resume start),
  `setTurnMode` writing `captureMode` into the draft and the host restoring its mode. The screen's wait before the request is
  tested with no AI call out; the labels it then sends are tested through a stubbed `frameLabels` (jest "flow v3 review 9:
  the skeleton and submit requests carry the labels"), and `draftRunning` with the fixture ("flow v3 review 3/7: a resumed
  draft starts with its start choice").
- Supersedes the flow v3 gaps "Earlier frames' `productYaw` refer to the old lock" (now per epoch) and "'Önizleme için
  yeterli kare hizalanamadı' cannot show today" (it now shows only for fewer than 3 aligned stills).

## Flow v3 review round 2

- Every still in `turn` and `both` consumes its current `turnEpoch`, even before a usable lock or depth mask. The first still with usable masked floor points becomes the reference and carries yaw and shift zero. Later stills whose tracking failed or was ambiguous carry `turnUnresolved: true`. An unusable still before the reference also carries this flag, and the server can find the reference by looking for its first usable yaw.
- Accepted stills and unresolved stills with a lock carry `turnPivot: [x, z]` in world metres. It is the pivot captured with the alignment input. Before a lock exists an unresolved still has no pivot. Retry, tap, re-measurement, a change to or from walking, and replacement of a temporary lock clear the reference and advance a used epoch. The native generation change also tells JS to take the new lock for guidance. Resume and append start past the draft's epochs. The finished `walk` manifest strips the turn fields.
- The JS manifest reader accepts a finite two-number pivot and the literal unresolved flag. The labelled manifest in the skeleton and test-only submit requests keeps both fields. The server can now fuse an unresolved `both` capture after the reference.
- Diagnostic error details keep filenames, dotted code names and versions. URLs, likely network hostnames and addresses, and bearer tokens are still redacted.
- The measurement card shows progress during the four-second label wait. Start, resume and append stay blocked through that wait, including when a draft read already started. The controller detaches from the native host when capture ends and can still collect the labels for its own measurement.
- The half-turn ambiguity check adds two ICP refinements to each accepted live pass. The search starts within 120° of the previous accepted yaw. A symmetric product turned farther than that in one step in `turn` can match at a wrapped angle, so the tracker can report ambiguity and leave yaw unresolved. The device timing and the live ARKit capture and re-lock paths still need a physical-device check.

## Wave 1 (device test 4)

Spec: OC-12-measured-skeleton.md §22.3. This section covers the native part (W1.1 native, W1.6, W1.7). The JS items
(W1.2-W1.5) are written up separately.

### W1.1 The appended still (native)

- **Cause.** A capture finished in one go never wrote `world.map`. `end()` fetched the map only for a pause or an
  interruption, and only `keepPaused` wrote it. So `prepareAppend` refused with NOT_FOUND.
- **Finish.** `end(.finished)` now fetches the map the way a pause does: `getCurrentWorldMap`, capped at 1.5 s. `settle()`
  calls the new `ProductDepthCaptureStore.writeFinished(in:manifest:worldMap:)`. That writes the map when one was fetched,
  then the manifest, then removes the draft.
  - Without a map the capture still finishes. It just cannot take an appended still.
  - A failed refetch in an append session leaves the earlier map in place.
- **Paused append.** A paused append session is now resumable natively (`reopen`). JS still lists a capture with a
  manifest as finished, and its card calls `prepareProductDepthAppend` again, which rebuilds the draft from the manifest.
  So through today's screens the paused append's stills are dropped. That is a JS-side gap. Before, the host rewrote the draft without `append`, so
  `reopen` refused it as NOT_FOUND because the manifest exists. Now:
  - `ProductCaptureHeader.append` is read in `productCaptureResume`.
  - `productCaptureDraft` writes `append: true` only for such a header. A plain draft's shape is unchanged.
- **Diagnostics.** `prepareProductDepthAppend` writes `{event: "append", ok, code?}` to the last capture's day file
  (`ProductDepthCapturePresenter.logAppend`, which hops to main). It writes nothing when no capture with diagnostics ran in
  this app session. The codes JS receives are unchanged: NOT_FOUND, BUSY, and the others.
- **Privacy.**
  - `world.map` is never in `listFiles`, the only files that leave the phone.
  - It is removed with `delete` and with the 14-day prune.
- **Test.** `ProductCaptureMathTests` "OC-12 §22.3 (W1.1, device test 4)" covers:
  - A finish with no seeded map, from a rich manifest: confirmed box, typed and confirmed size, "turn" stills including an
    unresolved one.
  - Then `prepareAppend`, `reopen` and `productCaptureResume` with every field kept.
  - A paused append that reopens with its new still.
  - The no-map finish: finished, with append NOT_FOUND.
  - BUSY while a host writes.
  - The two `append` lines.
  - `world.map` absent from `listFiles`, gone after `delete`, kept by a prune at day 0 and gone at day 15.
- **Cancel in an append session.** Follow-up: "Vazgeç", or any discarding end, in an append session no longer removes the
  folder, which is the finished capture.
  - The host's `release(discard:)` calls the new `ProductDepthCaptureStore.discardAppend(in:)` for an append header. That
    removes only the frame files whose index is past the manifest's frames (jpg, depth, conf, mask and AI crop) and the
    draft.
  - The manifest, the earlier stills and `world.map` stay byte for byte. The capture is still listed as finished and can be
    appended to again.
  - With an unreadable manifest, no still is removed; only the draft goes.
  - Test: in the W1.1 block, "Vazgeç in an append session".
  - Only compile-checked: the host's call in `release`.
- **Known.**
  - "Bitir" now waits up to 1.5 s for the map, like a pause.
- **Only compile-checked.**
  - The host's `end()` and `settle()` wiring: the ARKit map fetch at the finish.
  - The bridge's `logAppend` calls.

### W1.6 Width from the widest band; centred lines (native)

- **Box rule.** `productCaptureMeasuredBox` replaces the body of `productCaptureBox`, which now wraps it and returns the
  same box.
  - The pooled least-area rectangle still gives the turn.
  - Within it, every 5 cm band from 0.10 m above the floor that holds at least max(30, 3 % of the points) has its own
    2nd-98th percentile extents.
  - Coordinator decision after review: width and depth are each the larger of the largest band's extent (the lowest band
    on a tie) and the pooled 2nd-98th percentile extent. So the rule only widens the box compared with the old one. The
    centre along each axis is the middle of whichever extent won, and so is that line's height. When the pooled extent
    wins, the line is drawn on the floor.
  - With no such band (a product under 10 cm, a sparse cloud), the pooled extents stay. This is a choice the spec does not
    make.
  - Band heights are returned beside the box (`ProductCaptureBandHeights`). They are not in `ProductCaptureBox.json`, so
    the manifest and JS signals are unchanged.
- **Measure lines.** `ProductCaptureMeasureFrame` is now the box's footprint centre plus the line heights.
  - The width line runs along the front edge at its band's height, centred. The depth line runs along the left edge at its
    band's height, centred. The height line still goes up the front-left corner from the floor.
  - Line heights are kept within the box. A declared box, or a box without bands, draws its lines on the floor as before.
  - `productCaptureMeasureDrag` maps a finger's ray to a length: twice the distance from the line's middle for width and
    depth, the distance from the foot for height. So a drag changes the size about the fixed centre.
  - `productCaptureConfirmedBox` keeps the frame's footprint centre. Before, it was rebuilt from the corner, which moved the
    centre with every drag (device test 4: -0.137 to -0.098 m).
- **Paths.**
  - The live box (`startVision`) uses the new rule.
  - The lock uses it too. `confirm` goes through the frame's centre; `follow` through `productCaptureResizedBox` on the
    live box's centre.
  - The turn pivot (`turnInput.pivot`) and the clip circle are the locked box's centre and size, so they follow.
  - `productCaptureNearSeed` keeps its own pooled mid-extent. It only places the radius filter, not the box.
- **Tests.**
  - "OC-12 §22.3 (W1.6) the width from the widest band": a synthetic chair turned 25°. It has a dense 0.38→0.33 m backrest
    (93 % of 6194 points), a 0.45 m seat-edge band at 0.41-0.44 m with its side edges, and thin legs.
    - Pooled width at the true turn: 0.362 m. This proves the fixture reproduces the bug.
    - New width: 0.450 m. Also asserted: yaw 25.0°, height, the centre across, the width line at the band's middle (0.425
      m), and that `productCaptureBox` returns the same box.
    - Without the seat edge, the legs make no band (width about 0.37 m). A 0.08 m product keeps the pooled extents and
      floor lines.
    - The chair's depth is 0.425 m, the pooled extent, which is larger than the seat band's 0.42.
    - Face-only test (in the same block): the same chair without the seat's side edges. Every band's depth is near 0 there.
      - The depth stays the pooled 0.425 m, and its line is on the floor.
      - The width still comes from the band: 0.440 m. A band seen face-on only trims about 2 %.
      - For both fixtures, the box is never narrower than the pooled extents on either axis.
    - Before the max rule, the face-only case gave a depth of about 0, while a valid box still came out.
- **Tests changed on purpose.**
  - The frame's `origin` assertions became per-line start and end checks.
  - "the corner stays" became "the centre stays".
- **Numbers that moved.** These are unchanged by the max rule.
  - The crowded-room merged-instance box (a negative case, asserted only to disagree) went from 1.781×2.348 to 1.850×2.381
    m.
  - The seed-filtered boxes (0.80×0.89×1.00) and every turn test are unchanged.
- **Only compile-checked.** The host's `boxLines` (dropped with any new box, set with a depth box), `drawMeasure` per line,
  and `measureDragged`.

### W1.7 The live turn log (native)

- `visionFinished` writes `{event: "turnLive", yaw, accepted, ambiguous, inliers, outline, iterations, shift}` for every
  applied live alignment that passes `ProductCaptureTurnLiveLog`.
  - The throttle allows at most one line a second by the frames' timestamps, plus one at once on any change of accepted or
    ambiguous.
  - It is cleared with the turn (`clearTurn`).
- **Units.** `yaw` is in degrees here; the `measure` lock line's `yaw` is radians. `shift` is "x,z" in metres with 4
  decimals.
- **Schema.** The new keys are native only, not in `jsKeys`.
- **Test.** "OC-12 §22.3 (W1.7) the live turn log" covers:
  - The throttle over an 11-pass sequence.
  - 10 lines over 10 s of steady 0.1 s passes.
  - A line at once after `clear`.
  - The line holding all seven fields.
  - JS refused.
- **Scope.** Only applied alignments are logged. One that arrives while a still is being written is neither applied nor
  logged.
- **Only compile-checked.** The call in `visionFinished`.

## Wave 2 (phone)

Spec: OC-12-measured-skeleton.md §22.5, items W2.2–W2.4. JS only: `guidedController.ts`, tr/en i18n and tests in
`objectCaptureFaces.test.tsx` ("OC-12 §22.5 wave 2 (phone)"). The parser (`captureAi.ts`) is unchanged: the route still
returns the computed `face`/`faceYawDeg`/`faceConfidence`.

### W2.2 Whose left

- **Words** (`objectCapture.guided.turn.actions` / `.lower`):
  - tr: "Ürünü çevir: önü senin soluna baksın" (`turn_left`) and "Ürünü çevir: önü senin sağına baksın" (`turn_right`),
    with lower-case forms "ürünü çevir: …";
  - en: "Turn the product: front to your left" and "…: front to your right".
- **Lines.** The words carry their own colon, so the lines around them changed:
  - `turnLine` is now "{{action}} ({{reason}})": "Ürünü çevir: önü senin soluna baksın (sağ yanı henüz yok)";
  - the new `reasonLine` "{{reason}}; {{action}}" covers a side asked that is not missing (it was a hard-coded colon);
  - `bothLine` is "{{reason}}; etrafından dolaş ya da {{action}}".
- **Which words (a deviation, for the owner).** The new words name an end state: where the front points. The §21.3 mapping
  takes them from the guidance prompt (the camera should go right round the product → `turn_left`). That only names the
  right end state while the camera is in the product's front half.
  - Just after the back still (camera at 180°), the shortest way to the right side is "left". The old mapping then said
    "önü senin sağına baksın", which by the contract shows the left side.
  - So `turnAction(side, prompt)` picks the words from the side asked: right → `turn_left`, left → `turn_right`, back →
    `show_back`, front, top and bottom → `show_front` (the top and the bottom are shot from above and below the front,
    azimuth 0; the top is usually asked with the camera at a side, where the prompt's "right" would turn the right side to
    the phone). Only without a side (the opening's three-quarter) does the prompt decide.
  - From the front half this is the same as before. The test pins it: prompt right → `turn_left`, because the front to the
    vendor's left shows the product's right side to the camera.
- **For the owner: the opening's three-quarter.** Under the default "İkisi" on a v3 host it reads "Sol ön çapraz henüz
  yok; etrafından dolaş ya da ürünü çevir: önü senin sağına baksın": a 90° end state for a 45° target. The words in the
  spec cannot say "half way"; a test prints the line, the wording is the owner's call.

### W2.3 A mind at work

- While the guide call is out (`pendingGuide`, within GUIDE_WAIT_MS, unchanged at 4 s), the line is "Yapay zekâ bakıyor…" /
  "The AI is looking…". It is sent from `startGuide` at once, and from every signal while the call is out.
- An answer in time, not judged blurred, shows for `AI_SEEN_LINE_MS` (3 s):
  - "Gördüğüm: sol yan (%85) · Sırada: ön" (en "I see: the left side (85%) · Next: the front");
  - the face from the computed `face`, its percent from `faceConfidence`;
  - "Sırada" from the request the answer led to (`ai.next`: a side, "oturak yakın planı" for a part);
  - never the model's `reason`.
- A face of `unknown`, or under AI_FACE_MIN_CONFIDENCE (0.6, the label rule), reads "Gördüğüm: emin değilim · Sırada: …".
- **What wins.** A still being taken, a failed still, the measure lines and the size question come before the line. The
  answer's line also gives way once the shutter holds for the next still. Neither line holds the shutter. A new still
  clears the line.
- A failed call, a time-out, a late answer, NO_MASK, the AI turned off and a blurred answer show nothing new. The rules and
  the offline fallback are unchanged, and a late face still labels its still.

### W2.4 This face is done

- When the computed face (sure, ≥ 0.6) is one the other stills already show (the coverage without this still), the
  answer's line is "Sol yan zaten var; ürünü çevir: önü senin soluna baksın". That is the face, then the words that bring
  the next missing side (`turnAction` of the request).
- **Per mode:**
  - "İkisi": "…; etrafından dolaş ya da ürünü çevir: …".
  - Walk mode, or a host that does not track the turn: the walk words from the face's side round to the one asked
    ("Önü zaten var; sağa doğru yürü").
  - The request is not a missing horizontal side (the top, the bottom, a part, or nothing horizontal missing): the face
    only ("Önü zaten var").
- **Not a repeat when asked.** A still asked for that very side (one more view for the size) shows the W2.3 line, not
  "zaten var". This guard has no test of its own.
- **The spec's example, two differences.**
  - Direction: "Sol yan zaten var; önü senin sağına baksın" contradicts W2.1: front to the right shows the left side
    again. With the left covered and the right missing the line is "…; ürünü çevir: önü senin soluna baksın".
  - Prefix: the line keeps W2.2's full words ("ürünü çevir: …"); the example drops "ürünü çevir:".
  - The example is not in a test.

### Tests

- The tests are in `objectCaptureFaces.test.tsx`, "OC-12 §22.5 wave 2 (phone)":
  - W2.2: the words in tr/en; the pinned mapping; the right side from the front and from the back (the deviation); the top
    from a side (turn, "İkisi"); the three-quarter line for the owner; the left side, "İkisi" and `reasonLine`.
  - W2.3: the line while the call is out (tr/en, the shutter waits, nothing new at the time-out); failed and late calls; the
    answer's line, then the guidance; unknown and under 0.6; a blurred answer.
  - W2.4: turn mode (left again → right next; front again; back next); nothing horizontal missing; "İkisi"; walk mode, with
    its guidance unchanged after the line; the keys in both languages.
- **Changed on purpose:**
  - `objectCaptureFaces` "§21.3 … prompts per mode" (turn, both) and "turn mode: the back by what faces the phone": the
    new words and brackets.
  - `objectCaptureGuided` "guide: the AI's next request is taken when it answers within 4 s": the answer's line shows,
    then the hold line.

### Gaps

- The new lines log no `prompt` line. The native whitelist (`ProductDepthDiagnostics.swift` `prompts`) would drop a line
  with an unknown key. The `ai` line already records the answer. If wanted, the native side can add `ai_looking`,
  `ai_seen` and `ai_repeat`.
- 3 s for the answer's line and the hold rule are assumptions. The owner's device test should say whether the line stays
  long enough to read.

## Owner follow-ups (2026-11-28)

Native only (`modules/capabilities/ios`, the host tests, the D6 harness test); nothing in `apps/mobile/src`.

### A. Atomic append

- **Already atomic.** Every write on the finish and append paths was already atomic (`Data.WritingOptions.atomic`: a
  temporary file renamed over the old one). That covers the stills, the masks, the depth, the draft, world.map, the
  manifest and the AI crops.
- **The manifest is the one commit point.**
  - `writeFinished` serialises the manifest before it writes anything.
  - A first finish writes the map, then the manifest.
  - An append writes the manifest first and replaces the finished capture's map only after it. This deviates from
    "map first": with the map first, a failed manifest left a new map on an unchanged capture. It is a one-line revert.
  - The draft goes only after the manifest.
- **Closed holes.**
  - An append session's pause or backgrounding no longer overwrites world.map (`writeSessionWorldMap(append:)`). A paused
    append resumes relocalising to the original map.
  - `listFiles` lists only the manifest's frames. It throws STORAGE_FAILED when the manifest has no `frames`.
- **Tests ("Owner follow-up (2026-11-28) A").**
  - (a) A NaN manifest, a read-only folder and an immutable manifest.json all leave the finished capture byte-identical,
    and the session's still and draft stay.
  - (b) After a crash before the manifest, the capture is listed as finished with 3 stills, and the orphan is not
    listed. After `discardAppend` the folder is byte-identical.
  - (c) The full listing (dotfiles included) is exact after every write.
- **Gap (from before).** After a real crash nothing calls `discardAppend`. Orphan stills stay until the next append, a
  delete or the prune. A later append whose still 3 has no depth would pick up a stale `003.depth`.

### B. Bands that must not win

- Host tests ("Owner follow-up (2026-11-28) B"), with yaw 0 and the viewer on +z. The size, the centre and the line
  heights are checked each time, and each case has a variant that does win:
  - A sparse stray band (below max(30, 3 %)) does not win; dense, it would.
  - A ring under 0.10 m does not win; at 0.1125 m, it would.
  - Off-centre bands narrower than the pooled extent lose: the pooled width, its centre (0, not ±0.10) and the floor
    lines win.
- **Finding (not changed).** Points under 0.10 m still enter the pooled 2–98 % extent. A dense low ring wider than the
  body widened the 0.46 m box: to 0.55 m at 7 % of the points and to 0.90 m at 13 %. This happens because an axis is
  never narrower than the pooled extent (W1.6). This needs a coordinator decision.

### C. The upright turn of the 8 real stills

- **Fixture.** `modules/capabilities/tests/fixtures/device-test-4-rotations.json` holds only the 3×3 rotations,
  column-major. Swift and `experiments.test.ts` both read it.
- **Value.** In all 8 stills the camera's +x points down (x1 is −0.81 to −0.95), so world up is the sensor image's left.
  `productCaptureUprightTurns` and `d6UprightTurns` give **3** counter-clockwise quarter turns, which is one 90° clockwise
  turn.
- **Labels.** The older tests called camera +x up "portrait"; that is portrait upside down. The labels are fixed.
- **Direction tests.**
  - Swift paints marks where a point to the camera's left and one above the view project. After `productCaptureAiImage`
    they land in the crop's left half and top half, on all 8; a reversed turn fails.
  - The harness's pixel test runs the same rotation with turns 3.
- **Phone and harness agree.** `prepareAiImage` and `d6Crop` turn by the same still transform, with the same formula and
  no EXIF. The server's "side + front edge left = right face" matches.
- **Screen.** The capture host does not lock the orientation, and the preview is upright for the interface orientation.
  The manifest records no interface orientation. That the screen was portrait for these stills is inferred from gravity
  (x1 ≈ −0.9).
- **Remaining gap.** When the camera looks steeply down (|up in the image| ≤ 0.2), the crop takes no turn while the screen
  stays portrait. Top views do not use the front edge.

## Review round (native)

Wave 1 Code Review fixes, native only (`modules/capabilities/ios`, the host tests); nothing in `apps/mobile/src`.

### Round 1 (9e18c4cc)

- **Band pairs.** One band's outliers no longer widen or move the box: 20 stray points (0.15 % of the cloud) 0.30 m out
  in one band had widened a 0.40 m column to 0.70 m. A length must now hold in two adjacent qualifying bands. The pair's
  extent is the intersection of their extents, its line the lower band's middle; the widest pair wins (the lowest of
  equal ones). The pooled extent is still the minimum. The fixtures of "Owner follow-up B" moved the seat's top row so the
  seat spans two bands. Tests: "wave 1 Code Review: one band's outliers do not widen the box (the band-pair rule)".
- **The append keeps the box.** An append session finishes with the finished capture's manifest `box` byte for byte
  (the draft carries it as `appendBox`; the draft's own `box` stays null), never this session's lock or none. Tests:
  "wave 1 Code Review: a finished append keeps the manifest's box".

### Round 2

- **Stale files (M2).** This closes the stale-file part of the gap noted under "A. Atomic append": a stale `.depth`,
  `.conf` or `.mask` is neither picked up by a later still nor listed. Orphan stills from a crash still stay until the
  next append, a delete or the prune.
  - `writeFrame` first removes any `NNN.depth`, `.conf` or `.mask` that the new still does not have. A file that is
    not there is fine; one that cannot be removed throws STORAGE_FAILED.
  - `listFiles` lists only the files the manifest's frames name (`depth.file`, `confidence.file`), after the same
    checks as before (an upload name, a regular file, inside the folder). It no longer lists every NNN file below the
    frame count. A named file that is missing is skipped.
  - Tests: "wave 1 Code Review (M2): stale frame files after a crashed append". The S7b store test's manifest now names
    its files.
- **The nil alignment (M7).** A tracked live pass whose alignment is nil for too few floor points (fewer than
  `minPoints`, 30) logs `{event:"turnLive", reason:"points", turnPoints:N}`. It uses the same throttle as the other
  `turnLive` lines: "too few points" is a state of its own, so a change to or from it gets a line at once. A pass with no
  product, no depth or no turn input logs nothing. New diagnostics vocabulary: `reason` takes `points`, and `turnPoints`
  is a number. Tests: "wave 1 Code Review (M7): a nil alignment for too few points".

## P1 (device test 5)

Spec: `OC-12-device-test-5-design.md` §10, P1.1–P1.6 (the phone's JS). Tests: `src/__tests__/objectCaptureDeviceTest5.test.tsx`.

- **P1.1 One predicate.** `coverage.ts` `poseSeesSide(side, pose, azimuthKnown)` decides both the credit (`sidesOfStill`) and the
  shutter (`guidance.ts` `guide`: a request's step carries its `side`; `ready` also needs the predicate on the live pose, with no
  latch widening). The top is seen from `TOP_FACE_ELEVATION_DEG` (50°) for the label, the credit and the shutter alike (the cone
  test credited it from 40°, the shutter fired from 45°). An AI label adds its side (when the geometry already sees it, the azimuth
  is unknown or the AI is sure) and never takes away a side the geometry credits.
- **P1.2.** The top and the bottom come from the elevation and the distance alone: `phoneFace` names the top with the azimuth
  unknown; the bottom (≤ −15°, 0.5–2.5 m, only with "altı görünüyor") is credited without the azimuth. Their request steps have no
  azimuth: the shutter fires from any side.
- **P1.3.** The bottom is asked from −20°; `floorClampedTarget` cuts the distance so the camera stays ≥ 15 cm above the floor
  (the test 5 chair: 1.04 m, was −25° at 1.43 m), raises the elevation when that is too near, and returns null when no pose inside
  the credit clears the floor (a box centre below ~0.31 m): such a bottom is dropped, never asked.
- **P1.4.** Novelty: a view pose within 15° and 10 cm (product frame, both azimuths known) of an earlier still that counts does not
  fire the auto-shutter or the 20 s fallback; the line says "hazır; Deklanşör'e bas" and a press shoots. Every settled still that
  counts and leaves its request's side or part missing is a miss (auto, fallback or press): the first puts it after the fresh
  requests (`tried`), the second drops it ("Bu açıyı alamadık, sorun değil: bu kısmı tahmin edeceğim.", 3 s) and it is no longer
  required (not labelled "not shot"). `nextRequest` never returns a dropped request and never falls back to the whole list;
  with everything dropped and the stop rule not holding, the capture ends.
- **P1.5.** The guide call's coverage includes the still's own phone label and geometric sides. The AI's `next` is advice: it is
  taken only for a required side or part still missing, not dropped, and never the side the still was just labelled with.
- **P1.6.** The progress line is empty (no "x/24 kare, y/5 yüz") and "Gördüğüm" names only the face (no "%"). On `stage: failed`
  the card shows one sentence from `failedReason` (too_few_aligned, no_depth, template_mismatch, other/absent) and, for
  too_few_aligned, one button that appends stills (the screen's append request); a failed request (no server answer) keeps its
  own line without the card's sentence. `parseSkeletonResult` takes `failedReason` strictly: optional, only with `stage: failed`.
- **The AI's bottom (P1.7, phone side).** `AI_FACES` takes `bottom`. Since P1 follow-up 3 the manifest's faces
  (`PRODUCT_CAPTURE_FACES`) and the native word lists have it too, so a bottom label is written to its frame (and the
  diagnostics) as `bottom`; the coverage counts it.
- **Replay test** (synthetic, modelled on test 5): a turned chair, the turn unresolved after the reference, stills 5–10 from behind
  at 48° (the AI sure of "back"), still 11 at 52°, still 12 at −25° with the camera 4 cm above the floor: the top is credited by
  still 11, the bottom by still 12, and no request is asked a third time.

## P2 (JS)

Per OC-12-device-test-5-design.md §12 (P2.3 JS side, I4, the M3/I6 tests). Not committed; native and server parts are other agents'.

- **P2.3, the form.** "Duvara dayalı" and "altı görünüyor" are gone from `GuidedCaptureScreen`; `guidedFormOf` always starts with
  `againstWall: false`, `bottomVisible: false`, `declaredUnseen: []` (during the capture the back stays required and the bottom
  is not required, as the old defaults did).
- **P2.3, inference.** Bottom: `inferBottomVisible(template, aiParts)`: a legged template (four_leg_chair, cantilever_chair(_v2),
  armchair), unless the AI's parts name a plinth, or name an armchair's parts without `leg`. It uses the run's template
  (`controller.template.id`, set by the AI's "Onayla" or a chip) and the AI's parts (`controller.aiPartsNamed`). With no run
  facts (a re-measure from another session) it uses the manifest's template. Wall: the native signal `wallBehind` (an optional
  boolean in `CaptureSignals`; anything else reads as absent) through `controller.wallBehind`. It is null (unknown) until the
  native round sends it.
- **P2.3, the sheet.** A capture's first measure shows one `ConfirmSheet` card before the skeleton request. It has the
  measured box size in whole cm (the manifest's `box.size`), "Duvara dayalı mı?" and "Altı görünüyor mu?". A known value shows
  as "Evet"/"Hayır" with a "Düzelt" toggle. An unknown value has plain Evet/Hayır buttons, and "Onayla ve ölç" stays off until
  it is answered. The answers apply to the read manifest in `confirmedManifest` (`againstWall`, `bottomVisible`; against a
  wall `back` is added to `declaredUnseen`, and a back labelled there otherwise stays) before `manifestWithLabels` and the
  request. They are kept per capture, so a re-measure after an append does not ask again. Strings are in en/tr under
  `objectCapture.guided.confirm`; the old form keys are removed.
- **I4.** `failedCard` gives every reason one action. too_few_aligned, no_depth and other (or no reason) are `append`, shown
  as "Etrafında yürüyerek kare ekle" (`action.more`). template_mismatch is `team`: "Ekibe gönder", wired to the existing test
  stack submit (`submitMeasured`) when the file source is there; otherwise there is no button and the sentence `teamSendClosed`
  shows. The failed append runs `failedAppendRunning(draft, N)` with N = min(4, 40 − the capture's frames):
  `captureMode: 'walk'`, `appendStills: N`, and `dropped` taken from the draft's `droppedRequests`. The controller restores the
  dropped list and puts a host that reports another turn mode in walk mode once (`setTurnMode('walk')`). It does not end
  before N new stills are stored, whether the coverage is done or every remaining request was dropped, and it asks them round
  the product (front, right, left, back, skipping dropped sides). The done card's one-photo request is unchanged (N = 1).
- **Tests.** In `objectCaptureDeviceTest5.test.tsx`:
  - "§12 I4 the failed card (…)" (×5);
  - "M3: a late AI label that lands within / after LATE_LABEL_WAIT_MS";
  - "I6: a pre-lock live box with a low centre drops nothing";
  - "I6: a lock too low drops the bottom; a reachable re-lock un-drops it";
  - "I4: an append asks for its N new stills …".

  In `objectCaptureSkeletonScreen.test.tsx`, block "OC-12 §12 P2.3 the confirm sheet, I4 the failed card's action":
  - the inference;
  - `confirmedManifest`;
  - the sheet's prefill, and that "Düzelt" reaches the request's manifest;
  - no numbers but the size (tr/en);
  - `failedAppendRunning`;
  - the no_depth append;
  - "Ekibe gönder" posts the submit.

  `objectCaptureGuided.test.tsx` checks the form has no wall or bottom field. The existing screen tests answer the sheet
  through `startConfirmed`/`confirmSheet`.
- **Open.** The sheet is an in-screen card, not a modal. The capture-time coverage does not follow the inferred bottom: it
  stays not required, the old default. No controller test shows that the old code ended after one still under the same
  start, because a one-still done coverage needs a consistent measured size the harness does not give.

## P2 (native)

OC-12 §12 P2.3 native part and the `setDropped` fix (Mobile App Builder, native).

- **Wall behind, from depth.** Each live Vision pass after "Doğru" looks behind the locked box. That is `referenceBox`,
  world-fixed and not turned with the product, because a wall does not turn. It uses the high-confidence depth (confidence 2, every second pixel) outside the
  product's mask. Function: `productCaptureWallVerdict` in ProductCaptureMath.swift, limits in `ProductCaptureWallLimits`.
  The back face is the box's local −z face, the face away from the phone when the box was locked. The verdict is per pass:
  - **true**: points in the slab from 10 cm behind the back face to 3 cm in front of it (a flush wall within the box's
    error) fill ≥ 60 % of ten bins across the box width (any height
    from 3 cm over the floor to 50 cm over the box top). They also fill ≥ 80 % of the 5 cm bins from the floor to half the
    box height (beside the box, up to 30 cm out, where the box hides nothing). Each bin needs at least 3 points. The fitted
    lean is ≤ 0.27 m per metre.
  - **false**: the same coverage counts, but each bin may also be seen through: a ray from the camera crosses the
    slab's middle to a point beyond it.
  - **nil**: neither. This means the back was not in view enough, or there was no locked box.
- **Stabilised.** `ProductCaptureWallVote` reports a verdict only after the same one comes on 3 passes running. A nil pass
  neither counts nor breaks the run. The vote resets while the box is not locked (for example after "Yeniden ölç").
- **Signals.** `onProductCaptureSignals` sends `wallBehind: true | false` only with a locked box and a stable verdict.
  Otherwise the key is absent, which means unknown; JS's `CaptureSignals.wallBehind` already reads it. A change of the
  stable verdict is logged as a `box` line with `wallBehind`, a flag added to the diagnostics schema.
- **ARKit vertical planes: not used.** The session's `planeDetection` stays `[.horizontal]`. Adding `.vertical` would
  change the live session's cost and its floor handling, so it is left for a device test.
- **`setDropped` replaces.** JS sends its full current list. `productCaptureReplacingDropped`
  (ProductDepthCaptureStore.swift) keeps that list with repeats removed and in its order, and refuses a word that is not
  a side. `[]` clears the list, and the manifest and the draft then leave `droppedRequests` out.
- **Tests.** Block "OC-12 P2.3: the wall behind the locked box, and setDropped replacing the list" in
  `ProductCaptureMathTests.swift`, on a synthetic cabinet with occlusion by the box:
  - wall 5 cm behind gives true; wall 9 cm behind gives true;
  - wall flush gives true; wall 2 cm inside the estimated back gives true;
  - free-standing with the room's wall 1.6 m behind gives false; wall 80 cm behind gives false;
  - floor only, seen from the front, gives nil;
  - a wall behind 30 % of the width gives false;
  - the back not in view gives nil; no points gives nil;
  - the same verdicts on a box turned 90°;
  - a surface leaning 0.3 m per metre is not a wall. It fails on coverage (it leaves the slab), so the `maxLean` limit
    itself has no test;
  - the vote's runs;
  - the schema key;
  - `setDropped`: replace, dedupe, clear, refuse, and the key left out of the manifest and the draft, including after a
    resume.
- **Open.** The thresholds are synthetic, and no device capture has been replayed against them yet. "False" needs something within the 4 m depth range behind the box. From the front, the box hides the floor behind
  it, so a product with nothing in range behind it stays unknown (absent). A side view should give false, but no test
  covers it. Native does not write the verdict into the
  manifest. It is only a signal for JS's confirm sheet (b8418b9d); the confirmed value reaches the manifest through JS's
  existing path.

## P2 review fixes (JS, Mobile App Builder)

Fixes for the JS findings of the OC-12 P2 code review. Only `apps/mobile/src/**` changed; native and server untouched.

- **B2. The failed card's append keeps a turned capture turned.** The host's `setTurnMode` writes the whole capture's
  `captureMode`. In `walk` the server skips the fusion and stacks every frame in world space, the earlier turned stills
  included. `failedAppendRunning` now appends in `both` when the draft was `turn` or `both` (or stored none: the host's
  and the server's default), and in `walk` only when the draft was `walk`. The controller puts the host in the append's
  own mode (its `turnModeValue`), not always `walk`. Native `setTurnMode` accepts `"both"` (read only:
  `ProductCaptureTurnMode(rawValue:)` is `walk | turn | both`). Between `turn` and `both` the tracking flag is the same,
  so the turn is not cleared. The server's `realTurn` keeps the fusion for `both`. Walk guidance under `both`: `guide()`
  gives the same left/right directions. The line is `turn.bothLine` ("…; etrafından dolaş ya da ürünü … çevir"): walk
  round or turn, not walk-only. An ambiguous live turn falls back to the walk assumption. The test checks the `bothLine`
  text, not a controller line.
- **I1.** `submitMeasured` sends `confirmedManifest(manifest, confirmedFor[measured])`, so the sheet's wall and bottom
  answers go with the submit as they do with the skeleton request.
- **I2.** No "Ekibe gönder". `POST /submit` returns 409 SUBMIT_NOT_READY unless the stage is done and the template
  matches. Until a team-review route exists (an owner/CLO decision), the mismatch card shows the `teamSendClosed`
  sentence and makes no request.
- **I3.** `draftRunning` passes `dropped: draft.droppedRequests ?? []`, which covers resume, the one-still append, retry
  and the failed append. Native `setDropped` replaces the list, so a run without them would wipe the draft's drops at its
  first `noteDropped()`.
- **Minors.**
  - The `too_few_aligned` sentence has no number ("birkaç kare daha" / "a few more shots").
  - The `no_depth` sentence ends with "kare ekle" / "add shots walking round it", matching its button.
  - `inferBottomVisible('armchair', null)` is `null`: without leg evidence, the sheet asks yes/no.
  - The controller marks the append's mode as set only once `setTurnMode` resolves true. It is not asked twice while
    the call is out, and a refused call is asked again.
  - The `confirmSheet` test helper fails when no sheet shows. Starts that show none use `pressStart`.
- **Tests.**
  - `objectCaptureSkeletonScreen`:
    - "I4 the failed card's append … B2: in "both" for a turned capture, "walk" only for a walked one";
    - "P2 review I3: a resume, a one-still append and a retry start with the draft's dropped sides";
    - "P2 review I3: "Devam et" on a draft row resumes with its dropped sides";
    - "P2 review I2: a template mismatch offers no "Ekibe gönder" …";
    - the "Onaya gönder" test asserts the submit body (`againstWall`, `bottomVisible`, back in `declaredUnseen`).
  - `objectCaptureDeviceTest5`:
    - "P2 review B2: a turned capture's append puts the host in "both", never "walk"";
    - "P2 review minor: the append's mode is marked set only when the host took it".

## P2.5 (JS): the recorder's enable path, events, replay and "never uploaded"

Spec: OC-12-device-test-5-design.md §13 "P2.5 recorder build". The native recorder (apps/mobile/modules) is a separate wave.

- **Enable path** (`src/objectCapture/recording.ts`). A capture gets `record: true` in its start options only when both of these hold:
  1. The build flag: `productDepthCaptureEnabled()` (EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1, the test stack's flag). It is not `__DEV__`, because owner device builds are also made with `-configuration Release`.
  2. The capture AI test route answered this account on this API. This is the last AI call's outcome, kept in AsyncStorage under `oc12.captureAiRoute.v1:<API_URL>:<ownerKey>`:
     - a parsed 200, or a server answer that is not "off", sets it on;
     - `aiTurnedOff` (401/403/404, NOT_FOUND, AI_NOT_OPEN, AI_BUDGET) sets it off;
     - a network failure leaves it unchanged.

  There is no probe call. So a fresh install's first capture, and the first capture after the route is switched on, is not recorded.

  `startGuidedCapture`/`resumeGuidedCapture(…, { record: true })` drop the key without the flag. Without both conditions the key is absent, never `false`.
- **Bridge**: `recordProductDepthEvent(ownerKey, captureId, event)` in depthCapture.ts calls the native `productDepthRecordEvent`. It returns false when the method is missing (an older native build), on Android, or when the call throws.
- **JS events** (`CaptureRecorder`; fire and forget, never awaited, never throws):
  - Every event is `{ ...fields, t (JS ms), source: 'js', event, signalT (the last signals' native timestamp) }`.
  - A new capture's id is known only when the native start resolves. Until then the events are buffered (at most 2000) and flushed then.
  - Controller dep `record` (guidedController.ts):
    - `prompt` `{ key, line, progress, choices, phase, shutter }`, once per change;
    - `shutter` `{ decision: auto | fallback | press | novelty_block | drop | failed, request, … }`;
    - `still` (each stored still's result: index, transform, turn, sharpness, maskMargin, afterTap, expectedYaw);
    - `action` (every vendor action and choice id);
    - `turn_tap` `{ side, turn, base, yaw, expected }`, `turn_chip` `{ answer, base, tapped, yaw, expected }` and `turn_sent` `{ yaw, replace, ok }`.
  - Screen (GuidedCaptureScreen.tsx):
    - `ai_request` `{ kind, stills, coverage | labels, parts, hintKeys, confirmedSize }`. Never image bytes or hint text.
    - `ai_answer` `{ kind, stills, ok, answer, usd, ms }` or `{ ok: false, code }`.
    - `end` `{ status, frameCount, endReason }`.
    - `confirm` (the confirm sheet's answers and the inferred defaults).
- **Replay**: `scripts/replay-recording.ts`, run by `objectCaptureRecordingRun.test.ts` and gated by `OC12_REPLAY_RECORDING=<folder>` (optional `OC12_REPLAY_TEMPLATE`, `OC12_REPLAY_OUT`).
  - Inputs:
    - the signals from `frames/NNNNN.json` `.signals` and from `events.jsonl` lines with `event: 'signals'`;
    - the vendor's `action` events, at their recorded times (seconds are read as ms);
    - the recorded `still` results, in order;
    - the AI answers, keyed by `kind` plus the still indices.
  - Report:
    - `stillsToDone` and `withinBound` (≤ 12);
    - `loops` (a request asked again after another);
    - `shotsPerRequest`, `fires` and `fallbackShare`;
    - `noveltyBlocks` and `drops`;
    - P1b `taps`: per tap, the expected yaw against the first accepted native still turn after it, with the error.
- **Never uploaded**:
  - `isRecordingUri`: the folder name in any case, also percent-encoded.
  - `productCaptureFileSource` drops such a row whatever its name, and `skeletonFiles` refuses one too. This covers the skeleton and submit bodies.
  - Tests use a poisoned list whose rows have valid names and point under the folder, and assert on the xhr parts.
- **Native contract, as built in the parallel wave** (checked in its uncommitted diff):
  - A recording host puts `captureId` in its signals, and the screen flushes the buffer on the first one.
  - `recordEvent` appends to an existing folder after the session too, so late AI answers and the confirm sheet land.
  - Native stamps its own `t`, so JS lines also carry `jsT`.
- **Assumptions to check**:
  1. The signals carry no `captureId` when the host does not record; then the events wait for the start's result.
  2. The replay assumes native's Vision-rate signals are lines `{ event: 'signals', signals: <body> }` (or a frame's `signals`).
  3. The `t` clocks are assumed comparable after the seconds→ms rule. JS `t` is epoch ms and `signalT` carries the native timestamp for alignment.
- Tests: `src/__tests__/objectCaptureRecording.test.tsx` (17).
