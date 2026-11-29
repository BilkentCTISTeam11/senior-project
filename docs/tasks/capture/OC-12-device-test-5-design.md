# OC-12 device test 5 (f85451d9): root causes and the observing-capture design

Status: research and architecture only (2026-11-28). No code, no paid call. The owner's brief is
`/Users/ulasctmac/.claude/jobs/c4cf4548/tmp/t5/BRIEF-test5.md`; this document answers its five points, every test finding and the
orchestrator's options (a)–(g). Build under test: `f85451d9` (waves 1+2, §22 of `OC-12-measured-skeleton.md`).

Specialists (brief, "Uzmanlar"), all run in the foreground:

| Area | Specialist | Why |
|---|---|---|
| Architecture, phases, replay gate | Software Architect | the cross-cutting phone/server/AI split and contracts |
| Capture AI, model, effort, cost | AI Engineer | prompts, parsers, model choice and pricing are the AI's code (`capture-ai.ts`, the route) |
| LiDAR coverage map, turn tracking, width | AI Engineer (second instance) | depth geometry and ICP (`ProductCaptureTurn.swift`, `ProductCaptureMath.swift`, `fusion.ts`); it replayed the Swift maths in python on the real depth |
| Phone experience, ARKit | Mobile App Builder | the controller, screen, shutter, dial and ARKit limits |

Evidence: test 5 diagnostics `…/t5/ProductDepthDiagnostics/2026-11-28.jsonl` (11:36–11:41 UTC); capture
`…/t5/ProductDepth/330aeab8…/88414af5-0046-4653-93b6-6f3b8ebb5130` (21 stills, `captureMode: turn`, box 0.481 × 0.558 × 1.02 after the
owner's drag); test 4 capture `c6854292…`; the test stack's API log `/Users/ulasctmac/.claude/jobs/68d19766/tmp/octest-logs/api.log`
(local time, UTC+3); D6 report `oc12-experiments-out/D6/report.md`. Still numbers below are 0-based (the owner's "still 4" is index 3).

## 1. What actually happened (corrections to the brief)

- **The phone stood still and the chair turned.** The camera's azimuth about the box stayed within −29°…+15° for all 21 stills (manifest
  transforms). The chair's own turn, from depth (backrest centroid → seat centroid): 1, 98, −99, 177, 174, ~180 (5–10), 84 (11), 64 (13),
  −2 (15), −65 (19), 80 (20) degrees; it also moved 8–19 cm towards the phone. The AI faces agree with this truth.
- **AI_INVALID_ANSWER happened once, not three times** (11:38:39 UTC; API log line 4653, `outcome: invalid_answer, stop: end_turn`). The
  other two failures were `NO_MASK` (11:40:23, 11:40:33): no call was made (`guidedController.ts:858`).
- **The "top" stills were correctly labelled "back".** Stills 5–10 were shot from above behind a chair that faced away; the high backrest
  hides the seat (`005.jpg`). The mistake was the phone's, not the AI's (§2.2).
- **The server read only 12 of the 21 stills** (`SKELETON_MAX_PROJECTED_PIXELS`, `skeleton.ts:92`, 268–269), in capture order: six of them
  the near-identical top-from-behind stills; the clean front still 15 was never seen. 2 aligned (the reference and still 1), 10 dropped at
  the gate (`fusion.ts:540`), under `SKELETON_MIN_ALIGNED_FRAMES` 3 (`skeleton.ts:292–293`): the card's "Ölçüldü (olmadı)".
- D6 (offline, new front-edge prompt): faces 6/8 (5/8 before), side views 4/6 (3/6), 0 invalid answers in 8 calls, 0.001659 USD.

## 2. Root causes (brief: "Test 5 sonuçları" and the owner's points)

### 2.1 Turn tracking unresolved after still 3 (finding 1; owner point 1)
- Stills 1 and 2 were **false accepts**: truth +97°/−100°, accepted −0.6°/+0.1° (inliers/outline 0.94/0.86 at the 0° alias against
  0.83/0.64 at the truth). The seat's top-view footprint (~48 × 50 cm) is near-square; a side view shares only the seat cells with the
  front reference. The ambiguity check tests only yaw+180°, never ±90° (`ProductCaptureTurn.swift:295–313`).
- The false accepts were added to the reference unrotated (`:351`), pinning the yaw near 0°.
- Starts cover only ±120° around the previous yaw (`:275–279`) and `stepOK` (`:242`): the back views (~180°) could never be accepted.
- Starts are scored at zero shift (`:279`) while the chair moved 8–19 cm.
- With a clean reference, truth start and shift, stills 15, 19 and 20 resolve (0.94/0.86, 0.90/0.82, 0.92/0.92) but stills 1 and 2 still
  pass an alias and the back view 3 has too little overlap. **Conclusion: aligning each still to the first still's floor projection is
  ambiguous by design for side and back views.** A search fix helps near-front views only.

### 2.2 The "top" loop, 7 stills (finding 3; owner point 1)
- The shutter's top target is 55° (`guidance.ts:167–173`), the credit needs ≥ 50° (`coverage.ts:74`) and a sure AI label (≥ 0.8)
  overrides the geometry (`coverage.ts:189–190`). Stills 5–10 at 48–49° fired, the AI said back (right), nothing counted, it fired again
  about every 2 s.
- With the turn lost, the phone posed the request against the last accepted turn (`guidedController.ts:660`), so it believed the front
  faced the camera.
- Top and bottom need only the elevation, but `geometricSides` returns null for an unknown azimuth first (`coverage.ts:156`) and
  `phoneFace` checks `azimuthKnown` before the elevation (`coverage.ts:136`).
- No novelty gate: a request shot on target repeats without limit (`tried` grows only on fallback shots, `guidedController.ts:837`;
  `untried()` falls back to the whole list, `coverage.ts:280`).

### 2.3 The "under the seat" loop, 9 stills (finding 3)
- The bottom can never be credited: geometry is null with the azimuth unknown (`coverage.ts:156, 167`) and the AI's view list has no
  `bottom` (`captureAi.ts:27–28`, `CAPTURE_AI_VIEWS`). The form's `bottomVisible: true` made it required.
- Still 12 (elevation −25°, camera 4 cm above the floor) and `018.jpg` (a clear underside; AI `unknown` 0.3) were the bottom, shot and
  thrown away.
- The target is physically impossible: −25° at 1.43 m from a box centre 0.51 m high puts the camera 9 cm under the floor, hence nine
  "geri" (step back) prompts.
- The guide snapshots the coverage before the still's own label (`guidedController.ts:988–990`), so it asks for the side it is looking at.
- The AI's own "not photographed yet" answers were taken as the next request (`aiNext`, `guidedController.ts:1008, 1095`).
- The capture never reached `done`; it ended at 21 stills, by the owner's "Bitir" (inferred; under the 24 cap, `coverage.ts:34`).

### 2.4 "It does not shoot where it asked" (owner point 1)
- The shutter is pose-only (`guidance.ts` `guide`): distance ±10 cm, azimuth/elevation ±10°, aim ±12°, the mask in frame, 600 ms still;
  the AI plays no part. In turn mode the live azimuth is measured against the lock turned by the (wrong) live yaw
  (`guidedController.ts:551–552`), so it stayed ~0 while −45, 90, 180 were asked: only the 20 s fallback fired (5 of 21 stills).
- Side targets at 10° elevation are lower than the hand-held 17–37° seen in the log; distance is checked before azimuth
  (`guidance.ts:198`); there is no latch on aim/framing (shoot_here → reframe → tilt_up reset the hold, 14 s lost at 11:39:32).

### 2.5 AI_INVALID_ANSWER (finding 2)
- The refused text is not logged (`product-capture-ai.service.ts:146`). The call cost 0.000265 USD on the smallest body (92 KB):
  ~210–250 output tokens against ~85 for a valid answer. Likely, in order: `next.reason` over 120 characters (`capture-ai.ts:333, 459`);
  an extra key or value (`:450, :453`); `next` with both side and part (`:461–463`). The route parses free text with thinking off and no
  structured output.

### 2.6 Width 41 cm, true about 50 (finding 5; owner point 3)
- Replayed on still 0: the device's 0.414 is the k5/k6 band pair (0.38–0.43 m above the floor, 0.423 ∩ 0.414). Lost: ~2.4 cm to edge
  confidence (the seat-front pixels drop below confidence 2), ~1.8 cm to the 2–98 % trim, ~1 cm to the pair intersection.
- The mask silhouette's ends back-projected at the interior LiDAR depth give 0.466 (still 0) and 0.474 (still 15): +5 cm.
- Which part is 50 cm is not established: nothing at confidence 2 reaches it; leg span at confidence ≥ 1 (0.509) is a candidate; glossy
  leather at grazing angles lowers confidence. The owner's tape measure decides (§7).

### 2.7 "%85" (owner point 4)
- `guidedController.ts:1062` (`percent: Math.round(faceConfidence * 100)`) and `tr.json:2694` ("Gördüğüm: {{face}} (%{{percent}})"); it
  was specified in §22.5 W2.3. Also metric-like: "{{count}}/{{max}} kare, {{seen}}/{{required}} yüz" (`guidedController.ts:426`).

### 2.8 The failed card is a dead end (screenshot)
- The server answered `stage: failed` (request ok, 900 ms); `SkeletonResultCard.tsx:52` shows everything but the progress row only when
  done, and `SkeletonResult` has no reason field: no sentence, no request, no button.

### 2.9 Wall and bottom on the form (owner point 2)
- Asked at `GuidedCaptureScreen.tsx:378–381`; the bottom tick made an uncreditable side required (§2.3).

### 2.10 Owner point 5 ("use the AI more cleverly")
- The AI sees one crop per still, no history but its own labels, cannot say `bottom`, and its answers drive the request queue directly.
  The failures above are mostly the phone's bookkeeping, not the model's intelligence: the same Haiku labelled the hard views right.

## 3. The options (a)–(g): verdicts

| | Verdict | Reasoning |
|---|---|---|
| (a) live surface-coverage map | **Keep, after the tracker.** | A map in the product frame needs the product pose, which is exactly what failed. Proposed: a sparse 2 cm voxel hash with counts and normal buckets (~10–30k voxels, < 2 MB, 1–3 ms a pass at ~2 Hz, masked confidence-2 points). Gaps by normal bucket give concrete prompts. TSDF/`ARMeshAnchor`/`smoothedSceneDepth` assume a static scene and smear in turn mode (to verify); fine for walk mode. |
| (b) AI every 1–2 s | **Refute the timer, keep the idea.** | Latency is 0.8–1.8 s, so timed answers are always stale; 160 calls per 4 min ≈ 0.016 USD with prompt caching, 0.04 without; it hits the route's own 30/min throttle (`product-capture-ai.controller.ts:29, 103`) and sends more room imagery (a new CLO question). Instead: **event-driven** calls (each still; a dwell at a new pose bin; a tracking loss; a persisting gap): ~25–40 calls ≈ 0.005–0.008 USD per capture on Haiku. The AI never fires the shutter. |
| (c) wall, bottom, size inferred and confirmed | **Validate.** | Wall: a vertical plane within 5–10 cm behind the box. Bottom: floor or mask holes under the seat height (legs); the template implies it. The AI adds `placement` and `underside` on recognise. One confirm sheet; the form fields go. |
| (d) end-of-capture review | **Validate, after phase 1.** | Haiku + thinking first (owner decision): ~11k input, ~4k output (unmeasured) ≈ 0.003 USD, 5–15 s (assumption); `max_tokens` well above 300. Opus 5.5 ≈ 0.12 USD on the same input, only after measuring and asking. Sonnet 5.5 has no price in the repo (`ai-pricing.ts`): the route would fail `AI_MODEL_UNPRICED`. |
| (e) front from depth | **Validate.** | Backrest normal (PCA, h > 0.62) signed towards the seat band (0.30–0.50) worked on stills 0, 1, 2, 11, 15, 19, 20 (5–10° bias); fails when the seat is hidden (3–10). The AI's front edge is the second opinion; disagreement asks. |
| (f) width from edges / several stills | **Improve.** | An edge bias present in every view is not fixed by merging; use mask-silhouette ends at the interior depth per band, max over near-front stills (+5 cm shown), later refined on the 12 MP RGB (~0.5 mm/px at 1.3 m). |
| (g) replay gate | **Validate, with a limit.** | t4/t5 hold stills only (no live depth, poses or frames between stills). Gateable now: width, front from depth, face labels, still-to-still alignment, a still-level controller replay. Not gateable yet: the live map, live tracker, event-driven AI. These need a recorder build (an exception to (g) only the owner can allow). |

Also: server fusion stays, as a verifier/refiner seeded by the phone's pose and as Android's safety net; lift the 12-frame cap or select
frames by pose diversity. The skeleton fit stays on the server (authoritative for templates and the card).

ARKit/Android (assumptions, not verified in this session): Vision masks at reduced resolution and a 2 cm voxel grid fit at 2 Hz next to
the session on an iPhone 17 Pro; there is no thermal handling today (add a `thermalState` observer). Android: ARCore Depth is mostly
depth-from-motion (needs a moving camera and static scene): turn mode breaks; start with walk mode, typed size confirmed by hit-test
corners, ML Kit subject segmentation; raw depth only where supported.

## 4. Recommended architecture and phases (each gated by replay before a device test)

Phone (Swift + pure TS): ARKit session, Vision mask, box, stills store and diagnostics (reused); **one coverage predicate** in pure TS
that both fires the shutter and credits the still; later a **ProductTracker** (3D, model-to-frame) and a **SurfaceMap**. Server: fusion as
verifier, skeleton fit, card, end review. AI: event-driven guide with **structured output**, a closed request vocabulary, the gap list and
the last request in its input; the phone renders Turkish lines from the vocabulary.

| Phase | Content | Effort | Replay gate (offline on t4/t5) |
|---|---|---|---|
| P1 | One predicate for shutter and credit; top/bottom credited from elevation and distance without the azimuth; a novelty gate (a still within 15°/10 cm of an earlier one does not fire); no request asked a third time; feasible bottom target (e.g. −20° at ~0.6 m); `bottom` in the AI views; the guide sees its own still's label; no percentages; a failed card with a reason and one action; structured output and logging of refused key names on the route; prompt caching | S–M | t5 still-level controller replay: top credited by still 11, bottom by still 12, no request more than twice, ≤ 12 stills to done, fallback ≤ 10 % |
| P1b | Turn mode interim: "Ürünü çeyrek tur çevir, sonra 'Çevirdim'e dokun": the vendor's tap adds a known 90°, the tracker only refines ±20°, ±90°/180° rivals reported as ambiguous; the AI face and the depth front as cross-checks | S | t5: zero accepted stills with yaw error > 15°; ≥ 12 of 16 truth stills resolved within 10° |
| P2 | Silhouette width; front from depth; wall/bottom inferred and confirmed on one sheet (form fields removed); server reads all stills (or the most diverse 12) | M | width/depth/height within 2 cm of the owner's tape on t4 and t5; front right on every still with the seat visible |
| P2.5 | Recorder build (test stack only): 2 Hz low-res depth+confidence+mask, 10 Hz poses, 512 px frames, every gate/shutter decision, the full AI request summary and answer (~30–60 MB a capture) | S | replaying a new capture reproduces its live decisions exactly |
| P3 | 3D tracker against the accumulated model + surface-coverage map; gaps drive the requests | L | on recorded data: yaw error < 5° through a full turn; the map's gaps match what was shot; zero false accepts |
| P4 | End-of-capture review (Haiku + thinking, contact sheet + coverage map); event-driven guide on the gap list | M | paid replay on t4/t5/t6 through the ledger: ≥ 7/8 faces, no request outside the vocabulary, the review lists exactly the true gaps |

This is a plan, not a commitment: waves 3–4 (§22.2) do not start without the owner's explicit instruction.

## 5. How the "mind" shows to the vendor (owner point 4)

No numbers. One sentence, at most ~6 words of action, each tied to a real reason:

| Trigger | Line |
|---|---|
| a still stored on target | "Sağ yan tamam." |
| the pose repeats an earlier still | "Buradan zaten çektim; biraz daha yukarıdan." |
| top asked, the back hides the seat | "Yüksek sırtlık oturağı kapatıyor; önünü kendine çevir, sonra üstten çek." |
| no still shows the seat's front edge | "Oturağın ön kenarı hiç görünmedi; önden, diz hizasından bir foto daha çek." |
| a hole under the seat | "Oturağın altını göremedim; çömel, telefonu önden yukarı tut." |
| the bottom is covered | "Oturağın altı çekildi; altta başka bir şey gerekmiyor." |
| the AI named a part it did not see | "Arka bacak bağlantısını anlamadım; arka çaprazdan bir foto daha." |
| the AI disagrees with the tracker | "Ürün dönmüş görünüyor. Ne kadar çevirdin?" [Çeyrek sola] [Çeyrek sağa] [Yarım tur] |
| turn mode, next side | "Ürünü çeyrek tur sola çevir, sonra 'Çevirdim'e dokun." |
| back near a wall | "Arkası duvara dayalı görünüyor, doğru mu?" [Evet] [Hayır, arkasına geçerim] |
| the same request failed twice | "Bu açıyı alamadık, sorun değil: bu kısmı tahmin edeceğim. Sırada sol yan." |
| two stills disagree on the width | "Genişlik iki fotoda farklı çıktı; önden bir foto daha çek." |
| the mask touches the frame edge | "Ürün kadraja sığmıyor, bir adım geri." |
| the stop rule holds | "Yeterli, her yanını gördüm." (opens the confirm sheet) |
| fusion failed | "Kareler birleşmedi, ürün çekimde döndü. Ürünü bırak, etrafında yürüyerek 4 kare çek." [4 kare çek] |

On the live view: a floor arc where to stand (walk), an arrow on the box (turn), the dial's missing wedge pulsing, a "?" badge on the box
region the map or the AI did not understand.

## 6. Assumptions

- The owner's 50 cm is approximate and its part is unknown; the silhouette width (0.466–0.474) is measured, the 50 is not.
- ARKit/Android performance figures and the static-scene behaviour of `ARMeshAnchor`/`smoothedSceneDepth` were not verified here.
- The cause of the single AI_INVALID_ANSWER is inferred from its cost, not from its text.
- The capture ended by the owner's "Bitir" (inferred from the log).
- Costs of B2 and the end review are estimates from D6's measured tokens (~1.5–1.8k in, ~85 out per crop).
- Some of the experts' file:line references were not re-read by the orchestrator; they match HEAD `f85451d9` per the experts.

## 7. Open questions and the owner's decisions needed

1. The chair's tape-measured width (seat front edge, widest seat point, front-leg span), depth and height for t4 and t5, and the true
   face of each of t5's 21 stills (a draft from depth can be prepared for him to check).
2. Approve phase P1 (+P1b) as the next code wave, gated by the t5 controller replay.
3. Remove "duvara dayalı" and "altı görünüyor" from the form (inferred, then confirmed on one sheet).
4. Turn mode: keep it with the interim "Çevirdim" quarter-turn flow (P1b) until P3, or recommend walk mode until P3.
5. The AI is event-driven, not timed, and never fires the shutter.
6. A recorder-only device test (P2.5) as an exception to the replay gate: it stores room depth and frames on the phone (test stack, the
   owner's own captures; retention and deletion to be set, e.g. 7 days).
7. A new experiment cap for paid replays: a t5 replay (~27 guide + 2 recognise + 2 Haiku-thinking reviews) is ~0.012 USD, above D6's
   0.005 run / 0.01 total caps (0.0017 spent).
8. Android scope: walk mode and RGB silhouette only at first.
9. Sonnet 5.5 is unpriced in the repo; adding it is a pricing decision before any use.

## 8. Housekeeping

- The Software Architect wrote two throwaway scripts outside the checkout, `/tmp/oc12arch/bands.py` and `bands2.py`, against the
  instruction; the orchestrator may not delete outside the checkout, so they are left for the owner to remove.
- Owner steps from the last turn: the test stack ran `f85451d9` in device test 5 (per the AI Engineer's check of `wt-oc-test`) and
  D6 was run by the owner (report above, 0.001659 USD). Nothing was run by the orchestrator this turn.


## 9. Owner decisions (2026-11-28, `/Users/ulasctmac/.claude/jobs/c4cf4548/tmp/t5/DECISIONS-test5.md`)

1. Tape measure: the chair is 50 cm wide, 60 cm deep and 101 cm high (outer sizes). Which part is 50 cm wide was not stated: taken as
   the widest point (assumption). P2's size gate: every axis within 2 cm of these on t4 and t5.
2. P1 and P1b approved as the next code wave; gate: the t5 still-level controller replay with the criteria of §4.
3. "Duvara dayalı" and "altı görünüyor" leave the form; they are inferred from depth + AI and asked on one confirm sheet (P2).
4. Turn mode stays, with "Ürünü çeyrek tur çevir, sonra 'Çevirdim'e dokun" (P1b) until P3.
5. The AI is called on events, not on a timer, and never presses the shutter.
6. Recorder build (P2.5) approved: test stack only, the owner's own captures, kept on the phone, deleted after 7 days, never sent to the
   server.
7. Experiment cap raised: paid replays 0.05 USD in total, 0.015 USD per run, through the ledger; the cumulative spend is written before
   every run.
8. Android, first stage: walk mode and RGB silhouette only.
9. Sonnet 5.5's price is added to the repo's price table from the official Anthropic pricing page, with the source and date in a
   comment; its use does not start before measuring and asking the owner.

Order: P1 + P1b → replay gate → P2 → P2.5 (recorder build) → the owner's device test. P3 and P4 need the owner's explicit instruction.
Every wave: spec first, specialist agents in the foreground, an independent Code Reviewer, all tests and the iOS build, commit; no push;
nothing written outside the checkout (/tmp included).

## 10. P1 + P1b spec

Who does what, and why:
- **Mobile App Builder (JS)**: P1.1–P1.6, the guided controller, coverage, guidance and the card: pure TS on the phone.
- **AI Engineer (server/AI)**: P1.7–P1.9, the prompt, parsers, route and the skeleton result: the capture AI's code.
- **Mobile App Builder (native + JS, after P1 JS)**: P1b, the turn tracker and the "Çevirdim" flow.
- **AI Engineer or Mobile App Builder**: the replay harness (pure TS over a capture folder and its diagnostics, outside the repo, like D6).
- **Code Reviewer**: the wave's diff.

**P1.1 One predicate.** One pure function decides both "this pose would fill the request" (the shutter) and "this still counts" (the
credit), with the same thresholds; the AI label may add a side, never take away the side the geometry credits.
**P1.2 Top and bottom without the azimuth.** Top and bottom are credited from the elevation and distance alone (they do not need the
azimuth); a still at ≥ the top threshold with the product framed counts as top whatever the AI says; a still below the bottom
threshold within reach counts as bottom.
**P1.3 A feasible bottom target.** The target's camera position must be above the floor (e.g. −20° at ~0.6 m from the box centre,
clamped so the camera stays ≥ 15 cm above the floor); the shutter never asks for an impossible pose.
**P1.4 Novelty and no third ask.** A still within 15° and 10 cm of an earlier still does not fire the shutter (it can still be taken by
hand); a request that was shot twice without adding coverage is dropped ("Bu açıyı alamadık, sorun değil…") and the next one is asked;
`untried()` never falls back to the whole list.
**P1.5 The guide sees its own still.** The coverage snapshot sent with a still's guide call includes that still's own phone label; the
AI's `next` never names the side just labelled; the AI's `next` is advice, not the queue (the queue is the phone's coverage).
**P1.6 No numbers to the vendor; a failed card with a reason.** No percentages and no "x/y" counters in the guidance lines; the
"Gördüğüm" line names only the face. The card on `stage: failed` shows the server's reason in one sentence and one action (an extra
still, or "etrafında yürüyerek 4 kare çek", or "Ekibe gönder").
**P1.7 `bottom` in the AI views** (recognise and guide), with the face rule unchanged for the rest.
**P1.8 The route.** On a refused answer, log the refused key names (never the text); cache the system prompt (`cache_control`); keep
the strict parser; `next.reason` over its limit is cut, not refused (the likely cause of test 5's one invalid answer).
**P1.9 The skeleton result carries `failedReason`** (a closed code, e.g. `too_few_aligned`, `no_depth`, `template_mismatch`), strict in
both parsers and the shared fixtures.
**P1b The quarter turn.** In turn mode the next side is asked as "Ürünü çeyrek tur sola/sağa çevir, sonra 'Çevirdim'e dokun"; the tap
adds a known ±90° (or 180° for "yarım tur") to the product's yaw; the tracker only refines within ±20° of it and reports the ±90°/180°
rivals as ambiguous; if the AI face or the depth front disagree, the phone asks ("Ne kadar çevirdin?" with chips).

**Gate (t5 still-level replay, before P2):** top credited by still 11 at the latest; bottom credited by still 12; no request asked more
than twice; done within 12 stills; zero self-requests. P1b on t5: zero accepted stills with a yaw error over 15° (with the taps
simulated from the depth truth of §1).

## 11. P1 + P1b gate result (t5 still-level replay, code at 9b6fcd67)

Run: `OC12_REPLAY_CAPTURE=<t5 folder> OC12_REPLAY_DIAGNOSTICS=<t5 jsonl> npx jest objectCaptureReplayRun` (apps/mobile; TMPDIR and
`--cacheDirectory` inside the checkout); report under the git-ignored `oc12-experiments-out/replay/88414af5-…/report-9b6fcd67.md`.

| Criterion (§10) | Recorded stills (3 runs) | Strict run (every recorded still charged to the current request) |
|---|---|---|
| top credited by still 11 | PASS (11) | FAIL (dropped after 2 misses at 48°) |
| bottom credited by still 12 | PASS (12) | FAIL (dropped after 2 misses) |
| no request asked more than twice | FAIL: top × 8 recorded stills, of them on target × 1 | PASS (max 2) |
| done within 12 stills | FAIL: done after 13 stills (index 12) | FAIL: ended at 8 stills, top and bottom dropped |
| zero self-requests | PASS (0) | PASS (0) |
| P1b: zero accepted stills with yaw error > 15° | PASS (0; 10 of 12 truth stills within 10°; taps simulated) | n/a |

Reading (independent Code Reviewer, 2026-11-28): the two recorded-run failures are artefacts of a still-level replay, not defects of
the new logic. The replay feeds the stills the vendor took under the old app; the new controller would not have fired stills 1–10
(they are replayed as presses), and a replay cannot model the vendor answering the new prompts ("biraz yukarı"). §10's "bottom by
still 12" (0-based, the 13th still) and "done within 12 stills" also contradict each other on t5's fixed order. The P1b PASS is
close to circular (the modelled host accepts exactly the truth within ±20° of the tap).

Fair still-level versions proposed by the reviewer, for the owner to accept (not substituted here): (a) per request, the shots the
controller itself charges (auto or on target) ≤ 2 and the ask episodes ≤ 2 (t5: top × 1, bottom × 1: PASS); (b) the controller is done
at the first still at which the coverage of the stills so far is done with no drops (t5: still 12 both: PASS); the absolute "≤ 12
stills" and P1b's real measurement move to the P2.5 recorder replay and the device test.

**Status: the gate as written is not passed; P2 has not started.**

Open after the review round: I4 (the failed card's one action does not force walk mode or ask for 4 stills; other reasons have no
action), I5 deviation (under a prior only the half-turn rival is scored: ±90° rivals would refuse every right tap on a seat-only view),
no dedicated tests for M3 (late label) and I6 (pre-lock box), native `setDropped` only appends (a re-reachable bottom stays listed),
the cache-write bound (§22.7, owner).

### 11.1 Owner decision (2026-11-29) and the fair gate result

The owner accepted the reviewer's fair still-level gate: (a) per request, the stills the controller itself charged (auto, or on its
target) ≤ 2 and its ask episodes ≤ 2; (b) done at the first still at which the coverage of the stills so far is done with no drops.
The absolute 12-still bound and the real P1b measurement move to the P2.5 recorder replay and the device test. (The decision is
recorded here; the owner's `DECISIONS-test5.md` is outside the checkout and is not edited.)

t5 replay (criteria `fairAsks`, `fairDone` in `apps/mobile/scripts/replay-capture.ts`):

| Run | (a) charged ≤ 2, episodes ≤ 2 | (b) done at first coverage-done, no drops |
|---|---|---|
| recorded turns, ai-next none | PASS (charged top×1, bottom×1; episodes ≤ 1) | PASS (still 12 = still 12) |
| recorded turns, ai-next reason | PASS (same) | PASS (still 12) |
| P1b taps from the depth truth | PASS (right×1, top×1, bottom×1) | PASS (still 12) |
| strict: every recorded still charged (stress) | PASS (top×2, bottom×2) | FAIL (ends at 7 with top and bottom dropped: in that counterfactual the vendor never reaches either target) |

**Gate: passed on the recorded replay (the gate as decided). P2 starts.** The strict run is kept as a stress report, not the gate.

## 12. P2 spec (owner decisions §9; gate §11.1 passed)

Who does what, and why:
- **AI Engineer (geometry)**: P2.1, the silhouette width in the native box (`ProductCaptureMath.swift`), measured on t4/t5 by a
  host-test replay reading the captures by path. It is depth-plus-mask geometry, already analysed by this specialist (§2.6).
- **AI Engineer (server)**: P2.2 the front from depth on the server, P2.4 all stills read, the cache-write bound (§22.7).
- **Mobile App Builder (JS)**: P2.3 the confirm sheet and the form fields removed; I4 the failed card's action; the missing M3/I6
  tests.
- **Mobile App Builder (native)**: P2.3 wall-behind from depth; `setDropped` replaces the list; feeding the inferred values to JS.
- **Code Reviewer**: the wave's diff.

**P2.1 Width, depth and height from the silhouette.** Per 5 cm band, the extent along each box axis comes from the product mask's
silhouette ends back-projected at the band's interior LiDAR depth (confidence 2), not from the confidence-2 points alone; per axis the
largest of adjacent band pairs as today, never narrower than the pooled extent; flying pixels (confidence < 2) never set an extent.
Acceptance (owner's tape, §9.1): on t4 and t5, each axis of the auto box (before any drag) within 2 cm of 50 × 60 × 101 cm.
**P2.2 Front from depth.** The backrest's normal (the high band) signed towards the seat band gives the product's front; where it and
the AI labels disagree, the server trusts depth when the seat is visible, and the fused front reports which source it used.
**P2.3 Wall and bottom inferred and confirmed.** The form loses "duvara dayalı" and "altı görünüyor". Wall-behind: depth points or a
vertical ARKit plane within 10 cm behind the box across ≥ 60 % of its width. Bottom visible: a legged template (four_leg_chair,
cantilever, armchair with legs) or floor clearance under the box > 5 cm. After the scan one sheet shows the size, wall and bottom,
each with "Düzelt"; the confirmed values go to the manifest as today (`declaredUnseen`, `bottomVisible`).
**P2.4 The server reads all stills** (or the most pose-diverse 12 when over the pixel cap), never the first 12 in order.
**Open items closed with P2:** I4 (the failed card's action: an append in walk mode asking for N new stills, capped by the frames
left, the dropped list restored from the draft; one action for every reason, "Ekibe gönder" for template_mismatch); I5 (decision:
under a prior only the half-turn rival is scored, because a seat-only view cannot tell a right quarter tap from a wrong one; recorded,
not changed); M3 and I6 tests; `setDropped` replaces rather than appends; the reserve bound includes the cache-write rate.

## 13. P2 status (2026-11-29) and the P2.5 spec

**P2 code is complete and reviewed** (cc1d640f, 83742204, b8418b9d, c443f080, 315a0b1b, 06b105b1; review fixes ead42345, 0eeabcf1,
2f0fb5a2). **P2's size acceptance (each axis within 2 cm of 50 × 60 × 101) is NOT met:**

| Source | t4 W / D / H (cm) | t5 W / D / H (cm) |
|---|---|---|
| Phone live box (silhouette, before any drag) | 46.6 / 50.6 / 101.7 | 46.5 / 49.8 / 100.5 |
| Server fused cloud, full extent | 51.5 / 55.4 / 100.1 | 46.4 / 58.8 / 98.9 |
| Server fitted size returned | none (template mismatch: legRadius) | none (legRadius, seatThickness) |

Causes with numbers in OC-12-measured-skeleton.md §22.9–§22.10.1: the 50 cm width is likely the leg/base span seen only at
confidence ≥ 1; the depth from a front view is the points' extent (a side or back view is needed, and turn-mode fusion keeps 3
frames); the chair template misses structure (legRadius saturates); masks do not reach the server (a contract decision for the owner
and the CLO). Following the owner's order (P2 → P2.5 without stopping) the gap is carried into P2.5: the recorder collects exactly
the data these causes need (confidence-1 depth near the floor, masks, 2 Hz frames from every side), and the owner's device test
measures the sizes again.

### P2.5 recorder build (owner decision §9.6)

Who does what, and why:
- **Mobile App Builder (native)**: the recorder in the Swift capture host (ARKit frames, depth, masks, files, retention).
- **Mobile App Builder (JS)**: the enable path, the replay harness reading a recording.
- **Code Reviewer**: the wave, with privacy in scope.

**What is recorded** (only when enabled): at 2 Hz the frame's low-res depth and confidence (256 × 192, as stored today), the product
mask (512 × 512), a 512 px JPEG of the camera image, and the camera pose and intrinsics; at the Vision rate the live box, the turn
result and the guidance signals; every prompt, gate, shutter decision and still; the AI request summary (kind, coverage, parts; never
the image bytes again) and the full parsed answer. One folder per capture under the app's documents (`ProductDepthRecordings/<id>/`),
excluded from backup, complete file protection.
**Limits (owner, CLO):** test stack only (enabled only when the build is a debug/dev build and the API reports the test capture
capability, the route that is refused in production); the owner's own captures (the allow-listed test account); kept on the phone,
deleted after 7 days by the prune and with the capture; never uploaded (no request reads the folder; a test asserts it).
**Replay:** the replay harness reads a recording and drives the controller with the recorded signals at their recorded times (not a
still-level replay), so the absolute 12-still bound and P1b's real measurement (the tracker's accepted yaw against the tap and the
depth truth) can be gated on the owner's next captures.

### 13.1 P2.5 review fixes (2026-11-29): the enable path as built, M2, open M3

**Enable path as built.** A capture is recorded (`record: true` on the native start) only when both hold:
1. **The test-stack build flag** `EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1` (`productDepthCaptureEnabled()`). Not `__DEV__`: the owner's
   device builds are Release builds (`-configuration Release`, OC-TEST-PLAN.md), so `__DEV__` would never turn it on there.
2. **The capture AI test route answered this account on this API**, an outcome stored in AsyncStorage per API URL and owner. The
   server's allow-list is `PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS` (the AI gate interceptor's `assertOpen`: 404 while the switch is off,
   403 AI_NOT_OPEN off the list, both before the body is read). Review I1: the outcome is `on` only for a 200 or for a code the route
   returns only after that check (AI_REQUEST_INVALID, AI_IMAGE_COUNT, AI_IMAGE_INVALID, AI_IMAGE_TOO_LARGE, MULTIPART_LIMIT,
   MULTIPART_INVALID, OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED, AI_INVALID_ANSWER, AI_UNAVAILABLE, AI_TIMEOUT); `off` for
   401/403/404 and the off codes; a network failure, a bare 429, 5xx or 413 and HTTP_ERROR leave it unchanged (a proxy, the
   throttler or the body limit can answer before the gate).
   **The first capture after install:** with the flag on and no outcome stored for this API URL and owner, the app sends ONE free
   probe before the start: `POST vendor/product-captures/ai` with an empty multipart (`request: '{}'`, no images) through the same
   XHR helper, its result through the I1 rule. The server refuses `{}` with 400 AI_REQUEST_INVALID in `ProductCaptureAiService.run`
   (`this.request(...)`), before the image checks, the ledger reservation (`ledger.reserve`) and the model call, so it costs nothing.
   A marker written before the call keeps it to once per install per owner and API, also when it gave no answer; never with the
   flag off.

**M2.** No product label or free text is recorded: the recorded `ai_answer` drops the answer's `product` and `reason`, the guide
`ai_request` carries only `named` (whether a product name was sent), not the name, and the `prompt` event records the prompt's key
and choices, not the shown line (which can carry the AI's product name).

**I3.** The OBJECT_CAPTURE consent-withdrawal purge (settings and the withdrawn-consent sweep) also removes every product capture
recording of the owner (`deleteProductDepthRecordings(ownerKey)`, in the same `Promise.allSettled`; false on a native build without it).

**M3, open follow-up.** Not done: there is no native gate (an Info.plist key set only in the test-stack build) behind the JS flag, so
a non-test build that sets the EXPO_PUBLIC flag would still be able to record for an allow-listed account. To be added on the native
side before any wider build carries the recorder.
