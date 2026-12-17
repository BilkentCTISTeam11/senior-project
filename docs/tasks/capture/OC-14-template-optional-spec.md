# OC-14 template optional: capture without a template (spec, draft)

Date 2026-12-07. Status: draft, revision 2 (owner answers at the end, 7b91d94c1; architect review applied, no blockers).

**Source.** The owner said: "şablon zorunluluğunu kaldır" (`OC-14-flow-modes-spec.md` §12, 83a7c9910). Rule 40a lifted
rule 39's template-only model, and the OC-14 modelling agent uses only the stills, the depth, the recordings and the
declared size.

**Line numbers** are cited at 83a7c9910. The tree is clean.

**Separate specs.** Removing the flow modes (`OC-14-flow-modes-spec.md`) and the turn detector
(`OC-14-turn-detect-native-spec.md`) stay in their own specs. This change touches the same files, so each part notes
where they meet.

## 0. Rules that apply

- **Workflow** (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review, checks, local commit. No push,
  PR or deploy. Talk to the owner in Turkish.
- **Rule 19:** the manifest must not claim a template the vendor never chose (§2.4).
- **Rule 22:** no new Turkish string (§4). Approved strings that appear in new situations are listed in §4.
- **No paid calls.** The recognise and guide prompts do not change (§2.2).

## 1. What happens today with no template

- The opening (front, three-quarter) is followed by the recognise call. If the AI says `template: 'none'`, the phase
  becomes `noTemplate` (`guidedController.ts:1442`).
- In the `choosing` phase the chip "Başka bir ürün (kanepe, masa…)" (`template:none`, lines 599–600) leads to
  `noTemplate` too (line 1184).
- `noTemplate` shows `guided.noTemplate` with the buttons "Fotoğrafla tara" and "Değiştir" (lines 611–613).
  "Fotoğrafla tara" sets `photoRoute` and **pauses** the capture (`end('paused')`, lines 1190–1196).
- The screen then shows `otherProductNote` (`GuidedCaptureScreen.tsx:412, 557–558`).
- So a sofa, a table or a round piece gets only its two opening stills, kept as a draft. No coverage loop runs and no
  full depth bundle is recorded.
- The same placeholder already exists for captures that end before a template is confirmed:
  - the native header keeps the form's provisional `templateId` (`PROVISIONAL_TEMPLATE_ID = 'armchair'`,
    `GuidedCaptureScreen.tsx:61, 100`) with `templateConfirmed: false`;
  - the manifest carries both (`ProductDepthCaptureStore.swift:383, 394`);
  - `measure` skips the skeleton call for such a manifest (`GuidedCaptureScreen.tsx:293–298`, line `result.notMeasured`).

  This change builds on that path.

## 2. The change

### 2.1 Controller: a third template state, "none" (JS)

- **New state.** Add `templateNone: boolean` beside `templateConfirmed` (`guidedController.ts:328–329`), and an
  optional `templateNone` in `GuidedStart` (lines 115–117).
  - The constructor sets it before the first `ruleNext()` (line 434).
  - A new `setNoTemplate?(): Promise<boolean>` goes in `GuidedControllerDeps`, beside `setTemplate` (line 84).
- **The gate becomes `templateDecided`** (`templateConfirmed || templateNone`) wherever the flow waits for the choice:
  lines 526, 669, 845, 1272, 1279, 1302, 1319, 1327 and 1336. `templateConfirmed` keeps its meaning: a real template,
  the manifest's `templateId`.
- **Getters.**
  - `get template()` (line 437) returns `{ id, confirmed, none, decided }`.
  - `get parts()` (line 441) becomes `aiParts ?? (templateConfirmed ? templateRoles(templateId) : [])`. This covers both
    "none" and undecided. Today the recognise `ai_request` log (`GuidedCaptureScreen.tsx:375`) already records the
    placeholder armchair's roles before any choice.
- **`confirmNoTemplate(parts)`.** It mirrors `confirmTemplate` (lines 1200–1209): it sets `templateNone`, calls
  `setNoTemplate`, then `SHUTTER_START`, `stepChanged` and `advance`. It never calls `setTemplate`. It is reached:
  - from the recognise answer `template: 'none'` (line 1442), directly, with `answer.parts` (owner answer a). A late
    answer outside `recognising` is ignored, as today;
  - from the chip `template:none` (line 1184), with `this.answer?.parts ?? null`. This is the path "Değiştir" leads to,
    after a templated proposal too.
- **Removed:**
  - the `noTemplate` phase, from `ControllerPhase` (line 139) and `phaseLine` (lines 611–613);
  - its `change` branch (line 1179);
  - the `photo` choice (lines 1190–1196), `photoRoute` and `photoRouteChosen` (line 439);
  - the screen's photo-route branch (`GuidedCaptureScreen.tsx:412, 557–558`). Owner answer b.
- **The template choice stays, as an option.** The proposal and the chips work as today for products with a template.
- **A resumed "none" draft** comes back with `templateNone` but without `aiParts` or the product name (the draft does
  not keep them). Its parts are therefore `[]`, and its guide calls carry no product name.

### 2.2 The generic shot plan and parts

- **The coverage loop is unchanged** (`coverage.ts` `coverage`/`nextRequest`). It requires front, left, right and top;
  the back unless against a wall; the bottom only when visible. It also needs the size ready and at least 4 counted
  views.
  - That is the generic plan: front, both sides, back, top.
  - The fixed `shotPlan()` is not wired anywhere (OC-12 test 6, D2).
- **Parts** are the AI's `parts` (`FIT_PART_ROLES`, so no new roles), or `[]`. The coverage options (line 501) pass
  `templateId: null` and `parts: this.parts`.
  - `partSides` falls back to the first template that has the role.
  - A part never seen ends through the two-miss drop.
- **Close-ups.** A named part may be asked as `closeup_detail:<part>`. There is no part-independent close-up (owner
  answer c).
- **No API or prompt change.** The guide request takes `parts: []`: `listOf` accepts it (`capture-ai.ts:345–347`, used
  from line 370), and the text then reads "Named parts: none" (line 313).

### 2.3 Native (Swift)

- **The header** (`ProductDepthCaptureStore.swift:163–178`) gets `templateNone: Bool = false`:
  - read from the options and the draft (line 217 on);
  - written to the draft (line 419) and the manifest (next to `templateConfirmed`, line 394);
  - added to the list rows (line 729).
- **`templateId` keeps the placeholder** (validity, line 201), with `templateConfirmed: false`.
- **The bridge.** `setProductCaptureNoTemplate` goes beside `setProductCaptureTemplate` (`CapabilitiesModule.swift:150`),
  and calls the host's `setNoTemplate()` (beside `setTemplate`, `ProductDepthCapture.swift:1031–1039`).
  - Guards: `!ended`, and not after `setTemplate` (then it returns false).
  - It sets `templateNone`, persists the draft and logs `template: none`.
  - `setTemplate` clears `templateNone`.
- **JS side.** `setGuidedNoTemplate` in `guidedCapture.ts` mirrors `setGuidedTemplate` (lines 220–224). An older native
  module without the function returns false. Then no flag is written, the manifest is only unconfirmed, and the result
  is today's `notMeasured` line: a safe fallback.

### 2.4 What else uses the template, and what it does with "none"

| Consumer | Where | With "none" |
|---|---|---|
| Coverage and guidance | `guidedController.ts:441, 501` | the generic plan (§2.2) |
| Recognise / guide | `captureAi.ts:64, 237`; `capture-ai.ts:370` | unchanged; `parts` may be `[]` |
| Finish on the screen | `GuidedCaptureScreen.tsx:417–429` (`setMeasured` + `runningSkeleton()` before `settled(GUIDE_WAIT_MS)`, then `inferredFor`, `measure`) | with `controller.template.none` the measuring card, `runningSkeleton` and the skeleton request are skipped, so no card flashes. `result.finished` stands (owner answer e) |
| Confirm sheet | `GuidedCaptureScreen.tsx:300–308` | **shown** (owner answer d). Its answers are recorded (`eventFor(..., 'confirm')`) and kept per capture. `inferredFor` uses `inferBottomVisible(null-safe)`, never the placeholder (line 428) |
| `measure` | `GuidedCaptureScreen.tsx:293–298` | after the sheet, a backstop: a manifest with `templateConfirmed: false` is never sent to the skeleton. With `templateNone` there is no `notMeasured` line |
| Result card, submit, append | `GuidedCaptureScreen.tsx:566–570`; `product-capture.controller.ts:160–161` | none: no card, no submit, no append |
| Draft row | `GuidedCaptureScreen.tsx:548`; rows `depthCapture.ts:360, 396` | **only** a `templateNone` draft shows `draftRow` with the approved `otherProduct` label. Undecided drafts are unchanged |
| Resume | `draftRunning`, `GuidedCaptureScreen.tsx:195–206` | passes `templateNone`. The parts are `[]` (§2.1) |
| Replay tools | `scripts/replay-capture.ts:354, 465, 562, 563` (`.confirmed`), `403, 441, 541` (placeholder id); `scripts/replay-recording.ts:163` | read `template.decided`/`none`. A "none" capture is not mapped to `template:<placeholder>` |
| Server skeleton / submit | `skeleton.ts:377, 511, 538`; `product-capture.service.ts:49` | never called from the phone for "none". **Rule 19 hazard** below |
| WP0 prep | `spikes/oc14/prep/prep_capture.py` | never reads `templateId` (checked) |

**Rule 19 hazard (server).**
- `captureManifestOf` (`packages/photo-model/src/fit/capture.ts:268`) drops unknown keys, including `templateConfirmed`
  and `templateNone`.
- So a server given a no-template manifest would read it as the placeholder armchair and fit it.
- In this change the phone's gate is the only guard.
- WP6 must make the server honour "no template" (a nullable `templateId`, or reading `templateNone`) before any upload
  path exists. No test is added that would lock in the wrong reading.

**Retention.** Recordings are pruned after 7 days (`ProductDepthCaptureStore.swift:859`) and captures after 14
(line 36). The WP0 pull by hand must happen within 7 days of each capture.

### 2.5 Backward compatibility

- Old drafts and manifests have no `templateNone`, which reads as false.
- A draft paused in `noTemplate` by an older build resumes into the recognise step, where "Başka bir ürün" now
  continues.
- Templated products are unchanged.

## 3. Tests

- **jest, `objectCaptureGuided.test.tsx`.** The photo-route tests are **rewritten** (lines 251–268 and 873–899 assert the
  removed `noTemplate` line and the `photo` choice). They now prove:
  - a `none` answer continues shooting with `setNoTemplate` called once and `setTemplate` never;
  - the chip does the same, also after a templated proposal and "Değiştir";
  - a late `none` answer is ignored;
  - the recognise `ai_request` logs `parts: []` before a choice;
  - the guide request carries `[]` or the AI's parts;
  - the coverage ends on the five sides, the size and 4 views;
  - a named part is asked, then dropped after two misses;
  - a resumed `templateNone` draft has parts `[]` and no recognise step.
- **jest, the screen:**
  - no measuring card after a no-template finish;
  - the confirm sheet is shown;
  - `result.finished` without `notMeasured`;
  - the draft row is the `otherProduct` label only for `templateNone`;
  - an old native module (no function) falls back to `notMeasured`.
- **Replay:** a no-template recording through `replay-capture.ts` (by path) gives no `template:<placeholder>` choice
  and coverage done.
- **One shared JSON fixture** (a header with and without `templateNone`) is used both by the jest parser test and by the
  Swift host round trip (`run-host-tests.sh productcapture`, Mac). The Swift tests also check that `setNoTemplate` is
  refused after `setTemplate` and that `setTemplate` clears the flag.
- **No vitest** (the server is unchanged; see the hazard note).

## 4. Wording (rule 22) and cost

- **New strings:** none.
- **Approved strings in new situations:**
  - the `otherProduct` chip ("Başka bir ürün (kanepe, masa…)") now means "go on without a template";
  - `draftRow` with `otherProduct`;
  - `result.finished` alone after a no-template capture;
  - the part and loop lines now appear for products without a template: `why.part`, `ai.next.part`, `roles.*`,
    `prompts.dropped` and `finishing`, plus the confirm sheet's strings.
- **Unused:** `noTemplate`, `otherProductNote`, `photoRouteEnding` and `choices.photo`. They can be deleted in Part 2.
- **Cost.** A no-template capture now makes a guide call per counted still, as templated ones do.
  - Recorded guide calls cost 0.000106–0.000243 USD each (test 6 and test 7 `ai_answer.usd`).
  - So about 12 stills cost about 0.0015–0.003 USD per capture, within the OC-12 ledger's caps.

## 5. Parts

1. **Native:** `templateNone`, `setNoTemplate`, the rows, and the host tests.
2. **JS:** the controller, the screen, the parser, the replay tools, and jest.

Each part is reviewed on its own, and both ship in one build. They overlap the flow-modes Part 2 edits (the gate at
line 669), so the later one rebases.

## 6. Out of scope

- The flow modes and the turn detector.
- Upload and the server's "none" handling (WP6; the hazard in §2.4).
- A part-independent close-up.
- The photo route elsewhere in the app.

## 7. Risks and later owner questions

- **A misread template.** The recognise prompt says "When unsure between a template and "none", choose "none""
  (`capture-ai.ts:251`). With the silent continue (owner answer a), a chair or armchair read as `none` loses its
  measurement card, and there is no way back in that capture.
- **Later question.** Should the existing proposal (`recognised` + Onayla/Değiştir, no new strings) be shown for `none`
  answers, so the vendor can pick a template? Watch the empty-parts case: "{{product}}: " ends with an empty list.

## Owner answers (2026-12-07)

- **(a)** When the AI finds no template, the capture continues on the generic plan without asking the vendor.
- **(b)** The "Fotoğrafla tara" photo-route choice is removed from this screen. The photo route stays where it is
  elsewhere in the app ("Ürününü 3D tara").
- **(c)** There is no part-independent close-up. Nothing new is added, so there is no new wording.
- **(d)** No-template captures show the wall and bottom confirm sheet, the same sheet templated products show.
- **(e)** The existing "Çekim bitti: N kare kaydedildi." is enough as the result line.

## Mac host tests (2026-12-07)

The owner pushed `1bfcb76ec` from the Mac (fast-forward from `de6df4829`) and ran
`apps/mobile/modules/capabilities/tests/run-host-tests.sh productcapture` on it. This was the first compile of the
Swift changes. Results:

- `ProductCaptureMathTests`: OK.
- `ProductCaptureCostTests`: OK (p50 1.32 ms against a limit of 10 ms).
- `ProductCaptureReplayTests`: skipped, because `KEYIF_PRODUCT_REPLAY` is unset.

The iOS build and a device check are still open.
