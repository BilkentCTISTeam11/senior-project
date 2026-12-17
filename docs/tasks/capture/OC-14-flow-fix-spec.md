# OC-14 flow fix: left/right and the re-shoot loop (spec, draft)

Date 2026-12-06. Status: draft, revision 2 (after the architect review). Source: `OC-14-wp0-spec.md` §9.11 ("ready means the flow bugs
are fixed": the "one more left side" loop and the left/right mix-up of test 7). This is the only app code before Gate A.
Evidence was read on ai-server from `~/work/capture-spike-data/test7/` and `test6/`. Line numbers are from `events.jsonl`
and from the code at a7b3ab994.

## 0. Rules that apply

- **Workflow** (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review, checks, local commit. No push,
  PR or deploy. Evidence for every claim. Talk to the owner in Turkish.
- **OC-00 rule 19 / 40b**: nothing visible is invented. A still's side label is written to its manifest frame (`face`),
  which the server side reads. A side that was not shot must be recorded as not shot, never counted as seen.
- **OC-00 rule 22**: approved vendor wording is not changed, and approved sentences are not moved into new situations.
  This spec adds no wording, changes no `tr.json`/`en.json` text, and changes no AI line: the changed behaviour is limited
  to walk mode, where the AI lines are off (`aiLinesOn`, `guidedController.ts:1469`).
- **OC-00 rule 34**: an unshot side is asked for, or labelled "not shot". It is never silently treated as covered.
- **OC-00 rule 40 / WP0 §1**: no app code beyond this fix before Gate A. The bundle is copied from the phone by hand.
- **No paid calls**: none are needed to build or test this fix (§6).

## 1. Ground truth for test 7

The chair stood still and the owner walked around it. Each still's camera position was taken against the segment-0 lock
(`boxLock` line 13, yaw 10°). The upright images confirm the side. Still 0 shows the seat front. In a side view, the seat
front points to the image's right for the `left` face and to the image's left for the `right` face.

| still | seg | asked | phone frame of its own segment | az vs seg-0 lock | true face (image) | AI face (conf) |
|---|---|---|---|---|---|---|
| 0 | 0 | front | front | −4° | front | (recognise failed, AI_BUDGET) |
| 1 | 0 | three_quarter | **back** (productYaw 59.7°) | −94° | left | (failed) |
| 2 | 1 | side (press) | — | +94° | right | right 0.8 ✓ |
| 3 | 1 | top | top | el 71° | top | top 0.85 ✓ |
| 4 | 2 | left (fallback) | front (−7°) | −100° | left | **right 0.8 ✗** |
| 5 | 2 | left (press) | azimuth unknown | +85° | right | **left 0.85 ✗** |
| 6 | 3 | front (auto) | front (+7°) | −95° | left | left 0.8 ✓ |

**The true back was never shot, but the app's coverage said every side was seen** (line 191: `sidesSeen` has all five).
The back came from still 1's phone label and the left from still 5's AI label.

## 2. Finding A: the two conventions agree; the AI's left/right reading is unreliable (bug 1)

**Evidence.**
- Phone: `coverage.ts:12` and `phoneFace` (`coverage.ts:162`) put +90 at the right of a person standing in front of the
  product and facing it; `NORMALS.right = +x`.
- Server: `captureAiFaceOf` (`packages/photo-model/src/fit/capture-ai.ts:108`) maps side + front edge right to
  `left`/−90 and side + front edge left to `right`/+90. Worked through: a camera at −x sees the front (+z) on the image's
  right. The two conventions agree; **a sign flip is not the fix**.
- Side views checked on the upright stills (the seat front points to the image's right for `left`, left for `right`):

  | capture | still | true face | AI face (conf), events line | |
  |---|---|---|---|---|
  | test 6 | 1, 2, 3 | left | right 0.8 / 0.85 / 0.8 (72, 163, 227) | ✗ ✗ ✗ |
  | test 6 | 7, 8 | right (backrest on the image's right) | right 0.85 (385, 408) | ✓ ✓ |
  | test 7 | 2, 6 | right, left | right 0.8, left 0.8 (manifest, 198) | ✓ ✓ |
  | test 7 | 4, 5 | left, right | right 0.8, left 0.85 (142, 175) | ✗ ✗ |

  **5 of 9 side views are wrong: chance level, at 0.8–0.85 confidence.** Test 7 stills 4 and 6, from almost the same pose
  (−100° and −95°, same upright turn), got opposite answers. Front, back and top were right every time (test 6 still 0
  front 0.9, still 4 back 0.9; test 7 still 3 top). The crop actually sent was never seen (§8 e).
- The app lets a sure AI label override known geometry: `stillLabel` (`coverage.ts:174`) prefers an AI face from 0.6;
  `sidesOfStill` (`coverage.ts:197`, `adds` at line 210) adds the AI's side against the geometry from 0.8, or alone when
  the azimuth is unknown. Still 5 alone made `left` "seen"; with still 1 (Finding E) the true back was never shot.

**Root cause.** An unreliable answer (left/right on a side view) can credit a side and become the manifest `face`.

**Fix (JS, walk mode only).** Decision of the orchestrator after the review: in turn and "İkisi" mode the phone often
has no azimuth, the AI's side is what contradicts a "Çevirdim" tap (`checkTap`, line 738, uses `stillLabel`), and the AI
lines would show approved sentences in new situations (rule 22). So turn/both behaviour stays exactly as today (§8 b).
- `coverage.ts`: a pure option `aiLeftRight: 'trusted' | 'ignored'` on `stillLabel` and `sidesOfStill` (default
  `trusted`, today's behaviour), with a comment citing this tally. The controller passes `ignored` when
  `turnModeValue === 'walk'`, everywhere it calls them (coverage, `guideSnapshot`, `aiNext`, `checkTap`, `writeLabel`).
- With `ignored`: an AI `left`/`right` is not the label (the phone's, else `storedFace`, else `unknown`) and adds no side.
  AI `front`, `back`, `top`, `bottom` keep today's rule. In walk mode the azimuth is always known (no turn tracking).
- The manifest `face` follows the label (`writeLabel`), so walk captures carry the phone's side. The AI's answer is still
  recorded in `ai_answer`.
- No AI line changes: `aiLinesOn` is false in walk mode, so `answerLine`/`repeatLine` are not shown there.

**Tests** (jest, `apps/mobile/src/__tests__/`, `npm test` in `apps/mobile`):
- `objectCaptureCoverage.test.ts`: with `ignored`, an AI `right` 0.85 at azimuth −90 counts as `left` only; an AI `left`
  0.85 with no pose counts for no horizontal side (label `storedFace` or `unknown`); an AI `back` 0.9 still adds `back`.
  With the default, all of today's cases pass unchanged.
- `objectCaptureGuided.test.tsx`: in walk mode a guide answer `right` 0.8 on a still at −90 leaves `right` missing and
  writes `left` to the frame. In turn mode and in `both` the same answer behaves as today (label, dial, `checkTap`
  question, the `seen`/`repeat` line).

## 3. Finding B: every new ARKit session picks a new front (bug 3, and still 4's request)

**Evidence.**
- The relocalised world frame is shared (lock centres of segments 0, 2, 3 within 0.18 m; the manifest box from segment 1
  0.26 m from segment 0), but the lock yaw changes for a chair that did not move: 10° (line 13), −80° (line 124), −92°
  (line 183), −164° (manifest box).
- Still 6 was auto-shot as `front` 3.2 s after its lock (lines 183 → 187), +7° to segment 3's lock but −95° to segment 0's;
  the image shows the left. Still 4 is −7° to segment 2's lock, so the phone counted it `front`, and the `left` asked in
  that session pointed at the true back.
- Test 6 is not evidence for B: its lock yaws (−68°, −66°, −65°) kept the front while the chair was turned (§8 c).

**Root cause.** `productCaptureFrontYaw` (`ProductCaptureMath.swift:78`) turns the front to the viewer unless it gets a
`previous` yaw; Vision passes `previousYaw: box?.yaw` (`ProductDepthCapture.swift:1684`), nil in a new session. The draft
stores `"box": NSNull()` (`ProductDepthCaptureStore.swift:376`); an append keeps the manifest box only as `appendBox`
for the finish (line 723).

**Fix (native, Swift; walk mode only).**
- Keep the capture's front: a draft-only key `priorBox` (centre, yaw) written at the first confirmed lock; an append uses
  `appendBox` (the first lock's front once this fix is in; not for old captures such as test 7). Verify that
  `productCaptureDraft`/`productCaptureResume` accept the key.
- In a session with `segment > 0` and the walk mode, the prior yaw goes as `previous` to Vision
  (`previousYaw: box?.yaw ?? priorYaw`) and to the three-miss declared box (`productCaptureDeclaredBox`), only when all hold:
  (a) the session ran with `initialWorldMap` (`ProductDepthCapture.swift:801`); (b) tracking went `.relocalizing` →
  `.normal`, and the lock waits for it; (c) the live box centre lies within 0.35 m of the prior centre (assumption; test 7's
  spread is 0.26 m). A centre check alone proves nothing without a map (the origin is then the phone's start).
- A relocalisation timeout (assumption: 10 s after the first live box) falls back to the viewer, as does any failed check.
- `frontSource: "prior" | "viewer"` goes into the `boxLock` event, the diagnostics line and the locked box in the signals.

**Walk-mode resume relabels earlier stills (blocker found in review).** Walk frames carry no `turnEpoch`/`productYaw`, so
resumed stills are not `earlierEpoch` (`guidedController.ts:401`). `fillPoses` (line 923) poses every earlier still
against the new lock and calls `writeLabel`, so today a resume silently rewrites every earlier manifest `face` in the new
session's front. Fix (JS): when the locked box's `frontSource` is `viewer` and the session is a resume or append
(`segment > 0`), treat the resumed stills as `earlierEpoch` (keep stored labels, no re-pose). With `prior` they are posed
as today, which is then correct.

**Tests.**
- Swift host tests (Mac only: `run-host-tests.sh productcapture` uses `xcrun swiftc`; this host has no Swift toolchain):
  `productCaptureFrontYaw` with `previous` and a viewer at 90° keeps the front and the width/depth swap; a draft round trip
  with `priorBox` present, missing, and in an append draft; each gate failure gives `viewer` (no map, centre 0.5 m off,
  relocalisation timeout); turn and both mode always give `viewer`.
- `productreplay` (`KEYIF_PRODUCT_REPLAY`) on test 7: segment 2 and 3 lock yaws within 15° of segment 0. It needs
  `xcrun` and cannot run here, so it is mandatory on the Mac.
- jest, `objectCaptureGuided.test.tsx`: a walk resume with `frontSource: 'viewer'` keeps every earlier frame's `face`
  (no `writeLabel` for them); with `prior` it poses them; turn-mode resume unchanged.

## 4. Finding C: `next: left` and the coverage sent (bug 2: a symptom)

**Evidence.**
- `guideSnapshot` (`guidedController.ts:1529`) already adds the still's own phone label and geometry (P1.5). For still 5
  it had no `left` (line 170) because its turn was unresolved (line 168), so no azimuth. Still 4's snapshot had `front`
  from Finding B.
- The model cannot add its own face: the prompt says to take `next` from the two lists (`capture-ai.ts:275`), and the face
  is worked out afterwards on the server. `aiNext` (line 1543) already drops a `next` equal to the still's face (line
  1550); after still 5 the capture went to `finishing` (line 176), so `next: left` did nothing in test 7.
- The loop seen is test 6: `left` asked twice (lines 154, 218), the AI said `right` both times (wrong, Finding A),
  `next: left` was taken as a missing side, then `left` was dropped (line 228).

**Fix.** None of its own; A and B remove the cause in walk mode.

**Re-shoot side (test 6 B1, still present).** `requestPhoto` (`GuidedCaptureScreen.tsx:468`) starts the append with
`draftRunning(draft)` without `singleRequest`'s side. With no `appendStills` (the card's normal path) and the coverage
done, `advance` (`guidedController.ts:1278`) falls back to `{ side: 'front' }` (line 1298): that is still 6's request.
- Fix: a start field `appendSide` from `singleRequest`. In `advance`, it is the request while it is not in `dropped` and no
  still of this run has it in `sidesOfStill(still)`; the two-miss rule (`countShots`, P1.4) applies to it as to any side.
  The failed card's `appendStills` path (`failedAppendRunning`, `appendRequest`) is untouched.
- It depends on B: only with the prior front is the card's side the same side in the new session (walk mode).
- jest: an append with `appendSide: 'left'` asks `left` first with the coverage done; stops asking once a still counts
  for `left`; never asks it once dropped; `appendStills` runs unchanged.

## 5. Finding D: segment 1 was not recorded (the "same-session still" rule)

**Evidence.** Line 82: recognise answered `AI_BUDGET`, which is in `AI_OFF_CODES` (`captureAi.ts:82`), so
`captureAiRouteOutcome` (`recording.ts:27`, line 30) stored `off`, and a stored outcome is never probed again
(`probeCaptureAiRoute`). Session 1 started unrecorded: `events.jsonl` jumps from line 119 (segment 0 end) to line 120
(segment 2 start, `frameCount` 4). Its guide calls answered 200 (stills 2, 3 have AI faces), turning recording on again.
`AI_BUDGET` is thrown in the service (`product-capture-ai.service.ts:129`), after the allow-list gate. The borrowing of
poses from another session was the OC-13 spike's choice, not the app's.

**Fix (JS).** In `captureAiRouteOutcome`, `if (error.code === 'AI_BUDGET') return 'on'` after the `CaptureAiError` check
and before `aiTurnedOff`, so 401/403/404 keep precedence. The controller still turns the AI off for that capture. The
own-segment pose rule stays in the server fusion; the app does not refuse stills.

**Test.** `objectCaptureRecording.test.tsx` line 58 changes from `'off'` to `'on'` for `AI_BUDGET` (503); `AI_NOT_OPEN`,
401, 403 and 404 still give `'off'`.

## 6. The guide prompt and paid calls

- **The prompt does not change**, so the AI's behaviour does not change; Finding A stops using one answer in walk mode.
- No paid call is needed to build or verify this fix: unit tests and the recorded test 6/7 data.
- Later and separate: a prompt change for the side reading would change the AI's behaviour and could be shown only with
  paid calls (a replay of the 9 side crops, about 9 × 0.00012 USD, under 0.01 USD). Owner's yes needed (§8 d).

## 7. Out of scope, and the build

- **Out of scope:** uploading the bundle (WP6, after Gate A); new or changed wording; any behaviour change in turn or
  "İkisi" mode; **Finding E** (still 1 labelled `back` from a false 59.7° turn in "İkisi" mode, `turnAlignment` lines
  59–72: the turn tracker, a separate spec); server fit changes; old captures whose manifest box has a wrong front
  (test 7's is segment 1's, about 174° off).
- **No API or `packages/photo-model` change**, so no vitest tests.
- **Checks:** `npm test` (jest) and the typecheck in `apps/mobile`; the Swift host tests, `productreplay` and the iOS build
  on the owner's Mac.
- **A new phone build is needed** (A, C and D are JS, B is Swift). This host cannot build iOS.
- **Nothing enforces walk mode, and `both` is the default.** So "no still is credited with a side its image does not
  show" holds only for captures shot in walk mode.
- **Device acceptance (walk mode):** one walk-round capture, pause and resume twice, then an append from the card.
  Every resumed `boxLock` has `frontSource: "prior"` with its yaw within 15° of the first; every earlier manifest `face`
  is unchanged after each resume; no still is credited with a side its image does not show; the append asks the card's
  side; a segment after an `AI_BUDGET` answer has its own events.
  A tap on the product while the resumed session still relocalises stores the seed (and the Vision target) in the
  pre-relocalisation frame, so that session may end on `frontSource: "viewer"`: tap only after the relocalisation, and
  note any `viewer` lock with the `frontGate` event (`relocalised`) in the recording.

## 8. Open questions for the owner

a. Will you shoot the 8 captures in walk mode ("Etrafında dolaşacağım")? This fix applies only there.
b. Should Fix A later extend to turn and "İkisi" mode? There the approved AI sentences would appear in new situations
   (a confident answer would show "emin değilim"; "…zaten var; ürünü çevir" would no longer appear for left/right).
c. A product turned between sessions in turn/"İkisi" mode: keep the stored front, or first ask the vendor to show the
   front (new wording)?
d. Later, paid: a replay of the side crops with a revised side-reading prompt (under 0.01 USD)?
e. A free Mac check: run `productCaptureAiImage` (`ProductCaptureAiImage.swift`) on a recorded still with its mask and
   transform, and compare the crop with what the model said.

## 9. Owner answers (2026-12-07)

These answers come from the owner, quoted and translated.

1. **Remove the capture modes.** The owner said: "her ürünün çekimi kendisine özel olacak. Bu modları da mümkünse
   kapatabilir miyiz çünkü mantıklı değil." The app should work out from where the stills are taken how a product is
   being shot. Some products are fixed and not every side is visible. In a narrow space the vendor may turn the product
   by hand and shoot from the same spot. There is no single pattern. → This is a new scope with its own spec:
   `OC-14-flow-modes-spec.md`. The walk-mode gating in this spec is built as one switch (`aiLeftRight`, and the Swift
   prior-front gate) so that the follow-up can apply it in every case.
2. **Fix A in turn and "İkisi" mode as well: yes.** The owner accepts that the approved sentences then appear in new
   situations (rule 22): "emin değilim" for left and right, and no "…zaten var; ürünü çevir" for left and right.
3. **A product turned between sessions: keep the stored front.**
4. **Test 7 size:** tape, width 50 × depth 60 × height 90 cm (the owner first wrote 40 × 50 × 90 and corrected it).
   This matches the earlier estimate of 49–50 × 58–60 × 88–92 cm.
5. **iOS build and Swift tests on the owner's Mac: yes.**

## 10. Mac host tests (2026-12-07)

The owner ran `run-host-tests.sh productcapture` on the Mac at `de6df4829`, in the `oc-phone` worktree.
`ProductCaptureMathTests: OK` and `ProductCaptureCostTests: OK`; the latter gave p50 1.54 ms against a 10 ms limit.
`ProductCaptureReplayTests` was skipped because `KEYIF_PRODUCT_REPLAY` was unset. This was the first compile of the
Swift changes, and it passed. The iOS build and the device acceptance come next.
