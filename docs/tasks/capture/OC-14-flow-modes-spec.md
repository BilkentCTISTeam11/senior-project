# OC-14 flow without capture modes (spec, draft)

Date 2026-12-07. Status: draft for the architect review. Source: the owner's answers in `OC-14-flow-fix-spec.md` §9
(faed967d6): "her ürünün çekimi kendisine özel olacak. Bu modları da mümkünse kapatabilir miyiz çünkü mantıklı değil."
Code lines are cited at HEAD faed967d6. Another agent is building the walk-mode fixes of `OC-14-flow-fix-spec.md` in the
same tree, so this spec names the switches those fixes add instead of their changing line numbers. Evidence comes from
`~/work/capture-spike-data/test6/` and `test7/` (events `line N`, recorder `frames/*.json`).

## 0. Rules that apply

- **Workflow** (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review, checks, local commit. No push,
  PR or deploy. Every claim needs evidence. Talk to the owner in Turkish.
- **OC-00 rule 19 / 40b:** a side counts as shot only when the app knows it is that side. A side the app cannot tell is
  asked again, or recorded as not shot, and then filled.
- **Rule 22:** removed strings are listed (§1.3). Approved strings shown in a new situation, and any new wording, go to
  the owner for reading (§8).
- **Rule 40a:** one capture workflow. The server fuses object-centric (walk, turn, partial). This spec changes no server
  code.
- **No paid calls.**

## 1. How the modes work today

### 1.1 The switch

- The modes are `TurnMode = 'walk' | 'turn' | 'both'` (`guidance.ts:35`) and `PRODUCT_CAPTURE_MODES` (`depthCapture.ts:90`,
  the draft and manifest `captureMode`).
- The native side has `ProductCaptureTurnMode` (`ProductCaptureTurn.swift`, where `tracks` is false only for walk).
- The controller starts at `turnModeValue = 'both'` (`guidedController.ts:360`), or at the draft's `captureMode` (line
  410).
- The chips "İkisi / Etrafında dolaşacağım / Ürünü çevireceğim" are shown by `modeChoices` (lines 646–650) after "Doğru",
  until the opening ends. A tap goes through `choose('mode:…')` (lines 1131–1135) to the bridge `setGuidedTurnMode`
  (`guidedCapture.ts:186`), then `setTurnMode` (`ProductDepthCapture.swift:915`).
- `failedAppendRunning` forces `walk` or `both` (`GuidedCaptureScreen.tsx:219`). The controller pushes that mode to the
  host on an append (lines 784–791).

### 1.2 What each mode switches

| behaviour | walk | turn | both (default) | where |
|---|---|---|---|---|
| Native turn tracker (ICP of floor points), `turnAlignment` events, still `turnEpoch`/`productYaw` | off | on | on | `ProductDepthCapture.swift:1138, 1255, 1260, 1626, 1786` |
| Manifest frames | turn fields stripped (`productCaptureWalkFrame`) | kept | kept | `ProductDepthCaptureStore.swift:350` |
| Still posed against | the lock | the lock turned by the alignment | like turn; an ambiguous alignment counts as walking | `stillBox` 941–950, `liveAzimuthKnown` 994–996, `walkLike` 815 |
| Directions | walk words | quarter-turn ask + "Çevirdim" (`turnAsk` 657), `turnLine`/`reasonLine`, `settling` | `bothLine` "…; etrafından dolaş ya da ürünü çevir: …" | `line` 533, `turnLine` 549–560 |
| AI lines ("Yapay zekâ bakıyor…", "Gördüğüm: …", repeat) | off | on | on | `aiLinesOn` 1470, `repeatLine` 1507 (`repeat` vs `repeatBoth`) |
| Fix A, AI left/right | ignored | trusted | trusted | the walk-mode fix's `aiLeftRight` switch |
| Fix B prior front / resume keeps labels / `appendSide` | on | off | off | the walk-mode fix's Swift gate, `keepLabels`, `appendSide` guard |
| Server fit | world poses | fused | fused only on a "real turn" (`productYaw` ≥ `SKELETON_MIN_TURN`) | `packages/photo-model/src/fit/skeleton.ts:480–488` |

- The recorder is not mode-gated. It writes `turnMode` in its `start` event and a `turnMode` event (`ProductDepthCapture.swift:773, 925`).
- The signals carry `turnMode` (line 1624). JS reads it as "this host tracks the turn" (`guidance.ts:356`).

### 1.3 Strings that disappear (tr and en)

- `objectCapture.guided.turn.modes.{both, walk, turn}`: "İkisi", "Etrafında dolaşacağım", "Ürünü çevireceğim"
  (`tr.json:2691`, `en.json:2699`).
- `turn.turnLine`, `turn.reasonLine` and `ai.repeat` were shown only in turn mode. They become unused unless §2.3 keeps
  them. The implementer lists the final set after the build.

## 2. The proposal: one flow, decided per still

### 2.1 Finding E: root cause (test 7 still 1 labelled `back`)

- The chair stood still and the owner walked around it.
- The recorder frames, posed against the segment-0 lock, show the camera at azimuth −4° until 115101 s. It moved
  about 1.5 m to −94° by 115104 s and then stood still (−93° to −95°) until still 1 at 115112.9 s.
- While the camera stood there, the tracker's accepted live yaws jumped −21 → 33 → 33 → −12 → 14 → −10 → 0 → 45 → 43
  → 22 → 37 → 6 → 28 → 34 (lines 56–80, about 0.5 s apart). A real turn cannot go back and forth by 45° in half a
  second.
- Still 1 was stored with `turnYaw` 59.7°, `turnAccepted: true`, inliers 0.996 and outline 0.985 (line 76).
- The phone then posed it at about −94 − 60 ≈ −154°, which reads as `back` (manifest `face: back`; the phone label sent at line 79).
- Cause: the ICP (`ProductCaptureTurn.swift`, `align`) compares the floor footprint seen now with the reference seen from
  the front.
  - From the side, a different part of the footprint is visible. A turned alias of it passes the inlier, outline and
    rival gates (`ProductCaptureTurnLimits`: `minInlierShare` 0.6, `minOutlineShare` 0.75, `ambiguityMargin` 0.05).
  - Nothing checks whether the camera moved, and nothing checks that the turn is stable over time.
- The tracker also fails the other way. In test 6 the camera stood still (all stills at −0° to −7° world), and the chair
  was turned so that its left faced the camera (stills 1–3, seen in the images). After a short 90° reading at
  78083–78085 s, the tracker settled on −5° to −9°, accepted at inliers about 0.97. That is the quarter-turn alias of
  device test 5 §2.1.
- So **a free-running tracker yaw is not evidence of a side**, whether it reads a turn or no turn.

### 2.2 The rule per still

The phone classifies each still by the camera's own ARKit pose, which is reliable, not by the tracker.

- **Walked.** The camera moved at least 20° in world azimuth around the locked centre, or at least 0.3 m, since the
  previous counted still. The product is taken as not turned: its yaw stays where it was, and the still is posed against
  the lock in world terms with its azimuth known.
  - The native tracker accepts no turn while the camera is moving or after it moved. Its reference is extended with the
    new points at the held yaw.
  - Test 7 still 1 → −94°, `left`.
- **Stood.** The camera stayed within those limits.
  - With the same request side as the previous still, or none, the still shows the same view. The novelty block applies
    (P1.4).
  - With a different horizontal side requested, only a product turn can have changed the view. The side then comes from
    the vendor, never from the tracker alone:
    - (a) After the quarter-turn ask and "Çevirdim", the expected yaw is used, and the tracker refines it only inside the
      ±20° prior window (P1b, `priorWindow`).
    - (b) Without a tap, the existing question opens: "Ürün dönmüş görünüyor. Ne kadar çevirdin?" (`turn.question`), with
      "Çeyrek sola / Çeyrek sağa / Yarım tur / Çevirmedim". The answer sets the expected yaw. "Çevirmedim" means the
      same view.
    - (c) Until one of these, the still's horizontal azimuth is unknown. It counts for top and bottom only, and the AI's
      `front` or `back` may still label it (right in both cases seen: test 6 stills 0 and 4).
  - Test 6 stills 1–3 → the question, not `front`.
- **Native gate for the manifest's `productYaw`** (the server fuses by it). An alignment is applied (`turn.apply`,
  `ProductDepthCapture.swift:1786`) and stamped on a still only if both hold:
  - the camera stood since the epoch's reference, with the camera position added to `ProductCaptureTurnInput`;
  - at least 3 consecutive alignments, about 1.5 s, agree within 10°, or a tap prior holds.
  - Otherwise `productYaw` stays at the held value and `turnUnresolved` is false.
  - The JS controller applies the same camera-motion test to the signals' `camera`, so a host turn is never used for a
    walked still. This also makes the rule testable on Linux.
- **Partial coverage (fixed product, narrow space).** These need no new mechanism:
  - A side the vendor can neither walk to nor turn to ends in the 20 s fallback and the two-miss drop (P1.4), or the
    vendor taps "Çekilmedi" (`notShot`, `guidedController.ts:1089`).
  - The side is then labelled not shot and filled on the server (rule 40b).
  - A wall behind the product keeps today's `againstWall` vote.
  - Walking and turning at the same moment is classed as walked. The product's turn is then missed, and the AI's
    `front`/`back`, where it disagrees, opens the same question (the `checkTap`-style check).

### 2.3 Directions without a mode

- The default line for a horizontal side is today's `both` line (`bothLine`: walk round or turn).
- After 8 s of directed time on a horizontal side with the camera stood (assumption D6), the phone shows the quarter-turn
  ask and "Çevirdim" (`turn.quarter.*`, `turn.turned`). Today these exist only in turn mode.
- A walk resets the ask.
- The AI lines stay on, as in today's default.

### 2.4 The OC-14 fixes, in every case (owner §9.2 and §9.3)

- **Fix A:** `aiLeftRight` is always `ignored`. The owner accepted "emin değilim" and no "…zaten var" for left and right.
- **Fix B:** the prior front is carried across sessions always, still behind the relocalisation gate (world map,
  `.relocalizing` → `.normal`, centre within 0.35 m, timeout → `viewer`). The stored front is kept even if the product
  was turned.
- **Resume keeps labels** when `frontSource` is `viewer`, always.
- **`appendSide`:** the walk-only guard is removed.
- The walk-mode fixes' switches become constants, then are removed.

## 3. Code changes (by name)

- **JS:**
  - Remove `modeChoices`, the `mode:` branch of `choose`, the append's mode push (lines 784–791), the `setTurnMode` dep
    and bridge, and `failedAppendRunning`'s mode.
  - `turnModeValue` gives way to a per-still and live `motion: 'walked' | 'stood'` from the camera pose.
  - In `stillBox`, `liveAzimuthKnown`, `walkLike`, `turnLine`, `turnAsk`, `aiLinesOn` and `repeatLine`, replace the mode
    tests by `motion` and §2.2/§2.3.
  - Add a trigger for the turn question without a tap (§2.2 b).
  - `TurnMode`/`PRODUCT_CAPTURE_MODES` stay only to read old drafts, manifests and recordings. A recorded `mode:*`
    choice is a no-op.
- **Native:**
  - The tracker always runs (`tracks` always true) with the §2.2 gate.
  - `setTurnMode` is removed, and with it `productCaptureWalkFrame` for new captures.
  - The signals keep `turnMode: "both"` as the "tracks" flag (or a new `turnTracked: true`, parsed with fallback).
- **Manifest and draft:** new captures keep writing `captureMode: "both"`.
  - The server treats an absent value as `both` (`skeleton.ts:485`), so no server, fixture or parser change is needed.
  - With Finding E fixed, a walked capture has no false "real turn", so `both` fuses only a true turn.
  - Old drafts and manifests with `walk`/`turn` still parse (`depthCapture.ts:300`, `capture.ts:289`) and are resumed
    under the one flow.
  - Dropping the field later is a separate change once the server no longer reads it.

## 4. Tests

- **jest** (`apps/mobile/src/__tests__/`, Linux):
  - `objectCaptureGuided.test.tsx`: no mode chips are ever shown.
  - A host turn of 60° with the camera moved 90° is ignored: the still is posed as walked and labelled `left`.
  - Stood with a different side requested opens the turn question. The answers quarter left/right/half/none set the
    expected yaw or the same view.
  - A "Çevirdim" tap credits the side through the prior window.
  - A fixed product (stood, no turn) ends in the drop or "Çekilmedi" with the side not shot.
  - An old draft with `captureMode: 'walk'`/`'turn'` resumes without a mode.
  - The OC-14 Fix A/B/labels tests run with no mode.
- **Replay** (Linux, no network): `objectCaptureRecordingRun` (`OC12_REPLAY_RECORDING`) on the test 7 and test 6 folders.
  The recorder frames carry `signals` (296 of 299 in test 7).
  - Test 7: still 1 is labelled `left`, and `back` stays missing.
  - Test 6: stills 1–3 ask the turn question and are not counted as `front`.
  - The report is written under `OC12_REPLAY_OUT` in the scratch directory, never committed.
- **Swift host tests** (Mac):
  - Tracker gate: a static footprint with the camera moving 90° accepts no turn.
  - A static camera with a footprint turned 90° plus a tap accepts it.
  - Alternating ±30° alignments are never applied.
  - `productreplay` on test 7 segment 0: no applied turn after 115101 s.

## 5. Out of scope

- Uploading the bundle (WP6).
- Server fit and fusion changes. Removing `captureMode` from the manifest schema.
- A better tracker (P3).
- A prompt change (paid).
- Walking and turning at once beyond the AI front/back check.
- Size measurement (owner §9.4).

## 6. Main risks

1. The thresholds (20°, 0.3 m, 8 s, 3 stable alignments) are assumptions. A vendor who shifts about while turning in a
   narrow space may be classed as walked, so the turn is missed.
2. Turned captures now need a tap or an answer for every side, which is more vendor input. Without it the sides go
   unknown and are dropped or filled.
3. The turn question's wording claims "Ürün dönmüş görünüyor" in a new situation: the phone cannot tell.
4. Removing walk mode turns the AI lines and the turn ask on for vendors who walk. These are approved strings in new
   situations.
5. The native gate changes the manifest's `productYaw`, and with it the server's fusion trigger. The test 6 and test 7
   fits must be re-run offline.

## 7. Build

The change is JS and Swift, so a new phone build is needed. The owner builds on the Mac; this host cannot build iOS.
The checks are jest and the typecheck in `apps/mobile`, the Swift host tests on the Mac, and the two replays.

## 8. Open questions for the owner

a. Turn question without a tap: may the existing "Ürün dönmüş görünüyor. Ne kadar çevirdin?" be used when the phone only
   suspects a turn? If not, a new sentence is needed for your reading, for example "Ürünü çevirdin mi? Ne kadar?".
b. The quarter-turn ask and "Çevirdim" would appear for any vendor who stands still for 8 s on a side. Is that acceptable
   (approved strings in a new situation)?
c. The AI lines ("Yapay zekâ bakıyor…", "Gördüğüm: …") would show for vendors who walk around too. Keep them, or show them
   only after a turn is suspected?
d. The removed chips "İkisi / Etrafında dolaşacağım / Ürünü çevireceğim": confirm they go with no replacement line.

## 9. Owner answers (2026-12-07) and the draft wording for his reading

The owner's answers to questions a–d:

- **a.** He does not want "Ne kadar çevirdin?". He wants "Ürünün yönü değişti, ürün ne tarafa bakıyor." The vendor names
  where the product's front points now, which is an absolute answer, instead of how far it was turned.
- **b.** He does not want "çeyrek tur çevir". He wants phrases such as "ürünün önü sağa / sola" or "ürünün önü kameraya
  dönük". "Çevirdim" becomes something like "yön değişti mi" or "ürün önünün yönü ne tarafa".
- **c.** Show the AI lines to every vendor.
- **d.** Remove the mode chips with nothing in their place.

Draft Turkish sentences, **not released until the owner has read them** (rule 22). They follow the existing approved
`turn.actions` wording, "önü senin soluna baksın":

| Key (today) | Today | Draft |
| --- | --- | --- |
| `turn.quarter.left` | Ürünü çeyrek tur sola çevir, sonra 'Çevirdim'e dokun. | Ürünü çevir: önü senin soluna baksın, sonra 'Yönü değiştirdim'e dokun. |
| `turn.quarter.right` | Ürünü çeyrek tur sağa çevir, sonra 'Çevirdim'e dokun. | Ürünü çevir: önü senin sağına baksın, sonra 'Yönü değiştirdim'e dokun. |
| `turn.quarter.half` | Ürünü yarım tur çevir, sonra 'Çevirdim'e dokun. | Ürünü çevir: arkası sana baksın, sonra 'Yönü değiştirdim'e dokun. |
| `turn.turned` | Çevirdim | Yönü değiştirdim |
| `turn.question` | Ürün dönmüş görünüyor. Ne kadar çevirdin? | Ürünün yönü değişti. Ürünün önü ne tarafa bakıyor? |
| `turn.answers` | Çeyrek sola · Çeyrek sağa · Yarım tur · Çevirmedim | Bana · Soluma · Sağıma · Arkası bana dönük |

How the draft changes the logic:

- **Absolute answers.** The answers to `turn.question` give the front's direction relative to the vendor, not an
  amount. The app works out the turn from the stored front (§9 of the flow-fix spec: the stored front is kept).
  - "Bana" means the front faces the camera.
  - "Soluma" means the front points to the vendor's left.
  - "Sağıma" means the front points to the vendor's right.
  - "Arkası bana dönük" means the back faces the camera.
- **No "Çevirmedim".** "Bana", or the direction it already had, covers it.
- **Which side the camera sees.** The mapping to the side the camera sees follows the code's convention (`coverage.ts`
  product frame) and is unit-tested for all four answers. Pointing the front to the vendor's right shows the product's
  left (−x).
- **English.** The English strings follow the Turkish wording once the owner approves it.
