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
- The lines start at a typed size when there is one, else at the measured size. They follow the re-found box until the
  vendor first drags an end; after that they stay where they are.

**The buttons.** "Yeniden ölç" and "Doğru" are a row above the two §19 rows. Their title size is the rows' size, lowered
only when the longer labels need it (`productCaptureRowFontSize`, host-tested at 320 pt and AX5).

**"Doğru".**
- The lengths become `header.declared`, with `sizeConfirmed = true`, and the lines go.
- JS gets `{action: "sizeConfirmed", size}`. Signals then carry `measure: "confirmed"` and `box.source: "confirmed"`.
- From then on, the box in use is the live box re-sized to the confirmed size about its own footprint centre.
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
- After "Doğru" the box in use is the live box re-sized about its own footprint centre, not about the lines' corner.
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
