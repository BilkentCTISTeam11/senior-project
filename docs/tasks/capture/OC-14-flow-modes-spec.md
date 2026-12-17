# OC-14 flow without capture modes (spec, draft)

Date 2026-12-07. Status: draft, revision 2 (after the architect review and the owner's answers in §9). Source: the owner's answers in `OC-14-flow-fix-spec.md` §9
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
- `turn.turnLine`, `turn.reasonLine` and `ai.repeat` were shown only in turn mode. They become unused unless §2.4 keeps
  them. The implementer lists the final set after the build.
- **Where the `turn.*` strings came from.** None of them is in `OC-09-advice-texts.md` or under rule 22's reading.
  - The quarter ask and "Çevirdim" are P1b's interim flow, which the owner approved as a plan on 2026-11-28
    (`OC-12-device-test-5-design.md` §9 items 2 and 4). The question and answers are in its table (line 156).
  - "önü senin soluna baksın" is W2.2 (`OC-12-measured-skeleton.md` §22.5, line 1830), part of wave 2, which the owner
    ordered in §22.2.
  - No word-by-word reading of these strings by the owner was found. §9's table is therefore their first reading.

## 2. Evidence: why neither the tracker nor the distance moved can decide

**E1, a false turn while walking (test 7, Finding E).**
- The chair stood still. The recorder frames, against the segment-0 lock, put the camera at azimuth −4° until 115101 s.
  It walked about 1.5 m to −94° by 115104 s, stepped about 0.5 m nearer at the same azimuth after "closer"
  (115104–115106 s, events lines 52–57), and settled about 115106 s.
- While the camera stood there, the accepted live yaws jumped −21, 33, 33, −12, 14, −10, 0, 45, 43, 22, 37, 6, 28 and 34
  (lines 56–80, about 0.5 s apart). The longest run of readings that agree within 10° is 2.
- Still 1 was a 20.8 s fallback (line 74). Its own still alignment, 11 iterations with no prior (so with the 120°
  `maxStep` window), stamped `turnYaw` 59.7°, accepted, at inliers 0.996 and outline 0.985 (line 76).
- The phone then labelled it `back` (line 79). The manifest holds `productYaw` 1.0417 rad, so the server's `realTurn`
  (`skeleton.ts:487`) fused a false turn. The offline fit of test 7 should be re-run with that yaw set to 0. It has not
  been run.

**E2, a real turn read as no turn (test 6).**
- The camera stood still (stills 0–3 at −2.7° to −5.9°, radius 1.2–1.4 m) while the owner turned the chair. Stills 1–3
  show the left side.
- The true 90° appeared once each time (90.1° at 78083.5 s, 89.8° at 78085.6 s). After that, every accepted live yaw from
  78086 s to 78105 s lies between −0.4° and −11.2°, about 40 readings.
- Stills 1–3 were stamped −4.8°, −6.0° and −5.7°. A "3 agreeing readings" gate would have accepted this wrong value.

**E3, a hand turn with a step (test 6, stills 3 → 4).**
- The camera moved 0.304 m horizontally but only 5.5° in azimuth. The chair was turned by hand: still 4 shows the back
  (AI `back` 0.9).
- A distance test of 0.3 m would class this as walking.
- The top stills sit at a radius of only 0.23–0.56 m (stills 5 and 6), where the azimuth means little.

**Conclusion.**
- The tracker's yaw is never the answer. At most it is a trigger (§3.3).
- Walking is decided by the change in azimuth around the lock centre, not by distance.
- A product turn is known only from the vendor (the tap or the answer, §9).

## 3. The design: one flow

### 3.1 Motion, one owner

- **Native** computes `moved` (walked or not) for every still and every signal frame:
  - It compares the camera's azimuth around the locked centre, in the world frame, with the azimuth at the previous
    counted still.
  - `moved` is true when the azimuth changed by at least 20°.
  - The azimuth is undefined when the horizontal radius is under 0.5 m (`moved` is then null: top or close-up).
  - Distance plays no part.
- `moved` goes into the signals and the still record, and so into the recorder.
- JS reads it, and keeps a pure port of the same function (`motionOf`) for the replay. Both are tested on shared vectors:
  the camera positions of the test 6 and test 7 stills from §2, with the expected classes.

### 3.2 The stamp rule (native, Part 1)

- **No prior, no applied turn.** Without a vendor prior (a tap, or an answer to the question), no alignment is applied
  to the box (`turn.apply`, `ProductDepthCapture.swift:1786`), and no `productYaw` other than the held one is stamped.
  - The held yaw is the last one set by a prior; at the start it is 0.
  - With a prior, today's P1b rule holds: the expected yaw, refined only inside ±20° (`priorWindow`).
- **Unresolved.** A still taken while the camera did not move (`moved == false`), with no prior, for a horizontal side
  other than the previous counted still's, is stamped `turnUnresolved: true` with no `productYaw`.
  - JS sends `expectTurn: true` in the still request for this case.
  - The server handles it under `both` (`mayBeUnresolved` → `fuseUnresolvedFrames`, `skeleton.ts:488`). So new
    manifests must keep writing `captureMode: "both"`.
- **Moved.** A still with `moved == true` is stamped with the held yaw, and its azimuth is known from the world pose.
  - Walking and turning at the same moment is classed as walked. The AI's `front`/`back` check (§3.3) is the guard.

### 3.3 The phone (JS, Part 2)

- **No mode chips.** Remove `modeChoices`, the `mode:` branch of `choose`, the append's mode push (lines 784–791), the
  `setTurnMode` dep and bridge, and `failedAppendRunning`'s mode.
- **Asking before the shot.**
  - When a horizontal side is requested and the last signals say `moved == false` for 8 s of directed time, the
    situation is an expected turn.
  - In that situation the phone shows the turn ask at once (§9: "Ürünü çevir: önü senin soluna baksın, sonra 'Yönü
    değiştirdim'e dokun") and **suppresses the 20 s fallback and the auto-shutter**, so the prior exists before the shot.
  - Test 7's still 1 was exactly such a fallback. A press stays possible; it is then an `expectTurn` still.
  - Walking (`moved` true) clears the ask.
- **The answer is absolute (§9).**
  - "Yönü değiştirdim" or the question's answer ("Bana / Soluma / Sağıma / Arkası bana dönük") gives the face the camera
    sees now: `front`, `right`, `left` or `back`. The front pointing to the vendor's left shows the product's right (+x).
  - The phone works out the product's yaw from the stored front: the camera's azimuth relative to the stored front,
    minus that face's azimuth (0, +90, −90, 180). The sign is unit-tested against `productCaptureTurnRotate`.
  - The yaw goes to the host as a prior: `setGuidedTurned` with an absolute target (`expectedYaw`), not an increment
    from a tap.
  - Today `answerTurn` returns without a tap (`guidedController.ts:713`), and `turned(by:replace:)` needs an
    `expectedYaw` (`ProductCaptureTurn.swift:410`). Part 1 adds `turned(to: absoluteYaw)`, which sets `priorBase` from
    the held yaw, and Part 2 calls it for both the tap and the answer.
- **The question.** "Ürünün yönü değişti. Ürünün önü ne tarafa bakıyor?" opens:
  - (a) after an `expectTurn` still with no prior;
  - (b) when the AI's `front`/`back` (0.8 or more) contradicts the phone's label;
  - (c) after a walk, when the tracker shows at least 3 alignments within 10° of each other and at least 45° away from
    the held yaw. The tracker is only a trigger here, never the answer; test 7's standing window never reaches 3.
- **An answer after the shot** labels that still: its face is written with `setFrameLabel` as a phone label, and the
  yaw becomes the prior for the next stills. The still's `productYaw` is not rewritten: it stays `turnUnresolved`. There
  is no native frame-turn rewrite in this change.
- **Fixed products.**
  - The turn ask gets a third choice, "Çevrilemiyor" (new string, §9 and §8 f), remembered for the rest of the capture.
    After it there are no turn asks and no `expectTurn`.
  - The line falls back from `bothLine` ("…; etrafından dolaş ya da ürünü çevir: …") to the walk line (`why` + prompt,
    existing).
  - Sides it cannot reach go through the two-miss drop or "Çekilmedi" to not shot (rule 40b fill).
  - Until that tap, a fixed product sees `bothLine`; this is listed for the owner (§8 f).
- **Labels and poses.**
  - `stillBox`, `liveAzimuthKnown` and `walkLike` use `moved` and the prior instead of the mode.
  - An `expectTurn` still without a prior has its horizontal azimuth unknown. It counts for top and bottom only, and the
    AI's `front`/`back` may label it.
- **The AI lines are shown to every vendor** (§9 c): `aiLinesOn` becomes "host tracks".
- **The walk-only switches of the flow fix become constants** (OC-14 flow-fix §9 items 2 and 3):
  - `aiLeftRight` is always `ignored`;
  - the prior-front gate and the resume-keeps-labels rule apply always;
  - `appendSide` loses its walk guard.
- **Old drafts.**
  - A draft or manifest with `captureMode: 'walk'` keeps its mode: turn asks are off and the stills are posed walked.
    The server would ignore new turns there anyway (`skeleton.ts:485`).
  - `turn` and `both` drafts resume under the one flow with `both`.
  - `TurnMode`/`PRODUCT_CAPTURE_MODES` stay only for reading. A recorded `mode:*` choice is a no-op in the replay.

### 3.4 Wording (Part 3)

- §9's table: `turn.quarter.*`, `turn.turned`, `turn.question` and `turn.answers`.
- Plus "Çevrilemiyor".
- Minus `turn.modes.*`.
- tr first. The en strings follow once the owner has read the Turkish. Nothing ships before his reading (rule 22).

## 4. Parts and order

1. **The pending flow-fix diff is committed first** (its own review).
2. **Part 1, native:** `moved`; no prior → no applied turn; `expectTurn` + not moved + no prior → unresolved;
   `turned(to:)`; the tracker always runs; `setTurnMode` and `productCaptureWalkFrame` removed for new captures; the
   manifest keeps `"both"`.
3. **Part 2, JS:** the chips removed; `motionOf`; the ask before the shot; the question triggers; the absolute answer;
   "Çevrilemiyor"; the constants; old drafts; the Linux replay.
4. **Part 3, wording.**

Each part is reviewed on its own, and all three ship in one build.

## 5. Tests

- **Linux now** (no device):
  - The per-still azimuth and radius classes from manifest transforms and `signals.camera`, which gives the thresholds'
    first check (§2 numbers).
  - jest `motionOf` on the shared vectors.
  - A pure TS port of the native gate run over the recorded `turnAlignment` events. Expected: test 7 applies no turn;
    test 6 stills 1–3 are `expectTurn` → unresolved.
  - The controller replay (`scripts/replay-recording.ts` via `objectCaptureRecordingRun`, `OC12_REPLAY_RECORDING`) on
    both folders. The test 7 recorder frames carry `signals` (296 of 299). Expected:
    - test 7 still 1 asks no turn question: `moved` is true (−4° → −94°), so it is labelled `left`, and the back
      stays missing;
    - test 6 stills 1–3 trigger the ask before the shot, and are not counted as `front`.
- **jest** (`objectCaptureGuided.test.tsx`):
  - no chips;
  - the four answers map to faces and yaws;
  - the fallback is suppressed while the ask is up;
  - "Çevrilemiyor" ends the asks;
  - a walk draft resumes as walk;
  - the Fix A/B/labels tests run with no mode.
- **Swift host tests (Mac):**
  - `moved` with the radius cut;
  - no prior → no applied turn;
  - unresolved stamping;
  - `turned(to:)`;
  - `productreplay` on test 7 segment 0 with no applied turn.
- **Device recordings the owner makes** (owner actions; short, his own products):
  1. a tapped turn, with "Yönü değiştirdim" and an answer;
  2. a hand turn in a narrow space, where the vendor steps a little;
  3. a fixed product with "Çevrilemiyor".

  These set the 20°, 0.5 m and 8 s thresholds, which are assumptions until then.

## 6. Out of scope

- Uploading the bundle (WP6).
- Server fit and fusion changes. Removing `captureMode` from the schema.
- A native rewrite of a stored still's turn.
- A better tracker (P3).
- A prompt change (paid).
- The offline re-fit of test 7 (noted in §2, not run here).

## 7. Main risks

1. Every turned side now costs the vendor a tap or an answer (§8 e).
2. The thresholds are guesses until the three recordings exist. A vendor who turns and walks at once is classed as
   walked, and only the AI's `front`/`back` catches it.
3. Unresolved stills depend on the server's `fuseUnresolvedFrames` and on the manifest keeping `captureMode: "both"`.
4. Suppressing the fallback can stall a vendor who ignores the ask. The press stays possible.
5. New wording (§9, "Çevrilemiyor") blocks Part 3 until the owner has read it.

## 8. Open questions for the owner

a.–d. Answered (§9).
e. **Product decision:** every side shown by turning the product now needs a tap ("Yönü değiştirdim") or an answer from
   the vendor. Is that acceptable?
f. **"Çevrilemiyor"** (new) on the turn ask for fixed products. And until it is tapped, a fixed product sees "…;
   etrafından dolaş ya da ürünü çevir: …" (`bothLine`). Accept both?
g. **Read §9's draft table** (quarter asks, "Yönü değiştirdim", the question, the four answers) together with
   "Çevrilemiyor".
h. **Make the three short device recordings of §5** (tapped turn, hand turn in a narrow space, fixed product).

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

## 10. Owner answers e and f (2026-12-07): no taps, the app works it out

- **e. No.** In the owner's words: "satıcı dokunmadan ürünün döndürüldüğünün anlaşılması gerekiyor. Çekim sürecinde
  olabildiğince çekim sürecini bölmeyecek şekilde yapmamız gerek." A turn must be detected without the vendor's tap,
  and the capture must be interrupted as little as possible.
- **f.** In the owner's words: "kişi ürünü çektiğinde çekilen üründe ürünün durumuna göre ve kişinin davranışlarına göre
  ürünün ne durumda olduğu ve nasıl çekim yapılacağı anlaşılmalı". From the product and the vendor's behaviour the app
  works out whether the product is fixed or turnable and how it is being shot. There is no "Çevrilemiyor" button.

What this changes in §1–§9:

- **Part 1's rule changes.** "Without a vendor prior, apply no turn" was a safe stop-gap, but it relies on taps that the
  owner rules out. The native tracker's yaw is still not evidence (test 6 alias, test 7 false 59.7°). So a turn must
  be detected by a **new, reliable, product-relative detector**.
- **The detector is open.** The server's object-centric tracking found the test 6 turns without the phone tracker
  (OC-13, f11b36ddb), so one candidate is to port a light version of it to the phone. A free feasibility spike on the
  test 6 and test 7 recordings comes first: `OC-14-turn-detect-spike.md`.
- **Until a detector is proven**, a still whose side the phone cannot tell is stamped unresolved and resolved on the
  server (`fuseUnresolvedFrames`). The phone never interrupts for it.
- **A fixed product** is inferred: the product never turns, and a side that is never reached is dropped by the
  existing two-miss rule and filled under rule 40b.
- **§9's question and answers** ("Ürünün yönü değişti. Ürünün önü ne tarafa bakıyor?") are at most a last resort.
  Whether they stay at all is asked back.
- **"Çevrilemiyor"** is dropped.

## 11. Wording approved (2026-12-07)

- **Approval.** The owner read and approved the Turkish draft sentences in the §9 table: "Yön sorusunun taslak
  cümlelerini kabul ediyorum". They are released, and English follows them.
- **How they are used under §10.** The turn asks guide a vendor who stands in front of a missing side. The question
  "Ürünün yönü değişti. Ürünün önü ne tarafa bakıyor?" is a last resort only, used when the detector cannot decide and
  the side matters.
- **A later wording change.** If the detector proves reliable, the asks no longer need the tap. The tail "sonra 'Yönü
  değiştirdim'e dokun" would then be dropped, which changes approved wording and needs the owner's reading again.

## 12. Owner decision (2026-12-07): the template is no longer required

The owner said: "şablon zorunluluğunu kaldır".

- **What blocks today.** A product with no template (sofa, table, a round piece) ends in the photo route
  (`guidedController.ts` 1182–1199, `noTemplate`). No depth bundle is recorded.
- **Why it can go.** Rule 40a lifted rule 39's template-only model, and the OC-14 agent uses no template.
- **Where it is specified.** The change has its own spec, `OC-14-template-optional-spec.md`.
- **Effect on the captures.** The 8 WP0 captures without a template wait for that build. Products that have a
  template (the chrome armchair, the matte armchair, the mirrored wardrobe as "Dolap / kutu") can be shot now.

## 13. Box editing is hard on the device (owner, 2026-12-07, test8)

On test8 the phone found the box at 50.7 × 51.6 × 90.5 cm, against a tape of about 61.5 × 75 × 90. The owner tried
"yeniden ölç" and then confirmed the box unedited (`measureConfirm` `edited: false`). His words: "ürünün boyutunu
sürükleyerek düzenlemeye çalışırken kamera hareket ettiği için zorlandım."

- **Owner decision.** This goes on the after-Gate-A list. Until then the vendor types the tape size into the form's
  size fields; they seed the AR box.
- **Candidate fixes (later spec):**
  - freeze the camera image while the box is edited;
  - when a size was typed, lock the box size to it, so the vendor confirms only the position and the facing.
- **Effect on WP0.** The phone box drives only guidance: centre and facing. The agent's overall size is the declared
  tape.
