# OC-14 template optional: capture without a template (spec, draft)

Date 2026-12-07. Status: draft for the architect review.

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
- **Rule 22:** no new Turkish string is needed (§4). Strings that go unused, and flow changes the vendor sees, are listed
  for the owner (§7).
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
- **The flow gate becomes `templateDecided`** (`templateConfirmed || templateNone`) wherever the flow waits for the
  choice today: lines 526, 669, 845, 1272, 1279, 1302, 1319, 1327 and 1336. `templateConfirmed` itself keeps its meaning
  (a real template, the manifest's `templateId`).
- **A new `confirmNoTemplate(parts)`.** It mirrors `confirmTemplate` (lines 1200–1209), but:
  - it sets `templateNone`;
  - it calls the native `setNoTemplate()` (§2.3);
  - it then resumes shooting (`SHUTTER_START`, `stepChanged`, `advance`).
- **It is reached from two places:**
  - the recognise answer `template: 'none'` (line 1442) calls `confirmNoTemplate(answer.parts)` directly (no proposal
    and no stop: §10 of the flow-modes spec asks for as few interruptions as possible);
  - the chip `template:none` (line 1184) calls `confirmNoTemplate(this.answer?.parts ?? null)`.
- **What goes away from the flow:** the `noTemplate` phase and the `photo` choice (lines 611–613, 1190–1196) and
  `photoRoute`. The screen's photo-route branch (`GuidedCaptureScreen.tsx:412, 557–558`) is removed with them (§7 b).
- **The template choice step stays, but it is optional.**
  - With a template the AI names, the proposal ("{{product}}: {{parts}}", Onayla / Değiştir) works as today.
  - "Değiştir" leads to the chips, where "Başka bir ürün" now means "no template, go on".
  - When the AI cannot be reached (`aiUnreachable`, then `choosing`), the vendor still picks a chip, as today.

### 2.2 The generic shot plan and parts

- **Sides.** With no template, the coverage loop (`coverage.ts` `coverage`/`nextRequest`) runs unchanged. It requires
  front, left, right and top, the back unless against a wall, and the bottom only when visible (`requiredSides`). It
  also needs the size ready and at least 4 counted view stills (`MIN_VIEW_STILLS`). That is the generic plan: front,
  both sides, back, top.
  - It is the same adaptive plan every template uses. The fixed `shotPlan()` (`shotPlan.ts`) is not wired anywhere
    today (OC-12 test 6, D2), so nothing in it needs a "none" entry.
- **Parts.** The parts are the recognise answer's `parts` (`FIT_PART_ROLES`, a closed list; no new roles), or `[]` when
  the vendor chose "Başka bir ürün" without an AI answer.
  - `get parts()` (`guidedController.ts:441`) must return `aiParts ?? []` when `templateNone`. Today it falls back to
    `templateRoles(templateId)`, which would hand the placeholder armchair's roles to a sofa.
  - The coverage options (line 501) pass `templateId: null` and `parts: this.parts` when `templateNone`.
- **Offline part rule.** `partSides` (`coverage.ts`) already falls back to the first template that has the role, so a
  named part such as `seat` or `leg` gets sides. A part with no sides counts only through the AI's `partsSeen`. A part
  never seen ends through the existing two-miss drop (P1.4).
- **Close-ups.** A named part may be asked as its `closeup_detail:<part>` request (`requestStep`), using the approved
  line `ai.next.part`. A close-up that is not tied to a part (a material or detail close-up with `part: null`) is not in
  the request vocabulary (`CoverageRequest` is a side, a part or the opening), and it would need new wording. It is left
  for the owner (§7 c).
- **AI calls: no API or prompt change.**
  - The guide request takes `parts: []`: `listOf` accepts an empty list (`capture-ai.ts:345–347`, used by the parser at line 370 on), and the text says
    "Named parts: none" (line 313).
  - The recognise call is unchanged; it may already answer `none`.
  - So no paid verification is needed.

### 2.3 Native (Swift)

- **The header** (`ProductCaptureHeader`, `ProductDepthCaptureStore.swift:163–178`) gets `templateNone: Bool = false`:
  - read from the start options and the draft (`fromOptions`, line 217 on);
  - written to the draft (line 419) and to the manifest (line 394, next to `templateConfirmed`).
- **The header stays valid with the placeholder `templateId`** (line 201). The manifest keeps `templateId` (the
  placeholder) and `templateConfirmed: false`, plus `templateNone: true`. Both readers drop unknown keys: the server
  (`packages/photo-model/src/fit/capture.ts:268`) and the phone parser (`depthCapture.ts`). So `templateNone` breaks no
  reader.
- **The bridge.** A new `setProductCaptureNoTemplate` next to `setProductCaptureTemplate`
  (`CapabilitiesModule.swift:150–151`) calls the host's `setNoTemplate()` (beside `setTemplate`,
  `ProductDepthCapture.swift:1031–1039`). It sets `templateNone = true` and `templateConfirmed = false`, persists the
  draft and logs `template: none`.
- **Draft list rows** (`ProductDepthCaptureStore.swift:729`) add `templateConfirmed` and `templateNone`.
- **No other Swift reads the template.** `ProductCaptureVocabulary.templates` is used only by the validation and
  `setTemplate`.

### 2.4 What else uses the template, and what it does with "none"

| Consumer | Where | With "none" |
|---|---|---|
| Coverage and guidance | `guidedController.ts:441, 501`; `coverage.ts` `partSides` | the generic plan (§2.2) |
| Recognise / guide | `captureAi.ts:64, 237`; `capture-ai.ts:370` | unchanged; `parts` may be `[]` |
| Native header and manifest | §2.3 | placeholder id, `templateConfirmed: false`, `templateNone: true` |
| Measure / skeleton call | `GuidedCaptureScreen.tsx:293–298` | skipped (the manifest is unconfirmed). With `templateNone` the `notMeasured` error line is **not** shown: `result.finished` ("Çekim bitti: N kare kaydedildi.", line 415) stands alone |
| Confirm sheet (wall, bottom) | `GuidedCaptureScreen.tsx:300–308` | not shown (it is reached only through `measure`). The manifest keeps the start values `againstWall: false`, `bottomVisible: false` (§7 d) |
| `inferBottomVisible` | `GuidedCaptureScreen.tsx:112–116, 428` | gets `null` for "none", never the placeholder |
| Result card, submit, append | `GuidedCaptureScreen.tsx:566–570`; `product-capture.controller.ts:160–161` (submit needs `done` + `templateMatch`) | no card, so no submit and no "one more photo" append. Templated captures are unchanged |
| Draft row | `GuidedCaptureScreen.tsx:548`; rows `depthCapture.ts:360, 396` | `templateNone` → `draftRow` with `template` = the approved `otherProduct` label ("Başka bir ürün (kanepe, masa…): N kare"). An unconfirmed draft with neither flag → the same label (today it wrongly shows "Koltuk / berjer") |
| Resume | `draftRunning`, `GuidedCaptureScreen.tsx:195–206` | passes `templateNone`. The controller resumes in coverage mode with no recognise step |
| Server skeleton / submit | `packages/photo-model/src/fit/skeleton.ts:377, 511, 538`; `product-capture.service.ts:49` | never called for "none" (the phone skips it). No server change. WP6 decides how an uploaded "none" bundle is fitted (§6) |
| WP0 prep | `spikes/oc14/prep/prep_capture.py` (branch `spike/oc-14-wp0`) | reads frames, faces, depth and box and takes the declared size from the command line. It never reads `templateId` (checked) |

### 2.5 Backward compatibility

- **Old drafts and manifests** have no `templateNone`, so it reads as false and the behaviour is today's.
- A draft paused in `noTemplate` by an older build (`templateConfirmed: false`, the opening's stills) resumes into the
  opening's recognise step, as any unconfirmed draft does. The vendor can then choose "Başka bir ürün".
- **Templated products are unchanged:** the proposal, `setTemplate`, the measure, the card and submit.

## 3. Tests

- **jest, `objectCaptureGuided.test.tsx`:**
  - an AI `none` answer goes on shooting with no stop, and `setNoTemplate` is called once;
  - the chip "Başka bir ürün" does the same;
  - with `templateNone`, `parts` is `[]` or the AI's parts, never the placeholder's roles;
  - the guide request carries those parts;
  - the coverage ends with the five sides, the size and 4 views;
  - a part the AI named is asked, then dropped after two misses;
  - a resumed `templateNone` draft skips the recognise step;
  - a templated capture behaves exactly as before (the existing tests pass unchanged).
- **jest, screen and parser tests** (the `GuidedCaptureScreen` tests and `depthCapture` parsing):
  - a manifest with `templateNone: true` is not measured, and shows `result.finished` without `notMeasured`;
  - the draft row shows the `otherProduct` label;
  - `templateNone` is parsed in drafts and rows, and an old row without it parses.
- **Swift host tests (Mac),** `run-host-tests.sh productcapture`:
  - the header with `templateNone` round-trips through the options, the draft and the manifest;
  - `setNoTemplate` persists it;
  - list rows carry it;
  - a draft without the key reads as false.
- **vitest (`packages/photo-model`),** only to lock the contract: a manifest with `templateNone: true` parses, with the
  key dropped. There is no server code change.

## 4. Wording (rule 22)

- **New strings:** none.
- **Reused approved strings in a new situation:**
  - `otherProduct` as the draft row's template name;
  - `result.finished` alone after a no-template capture.
- **Unused after this change:** `guided.noTemplate`, `guided.otherProductNote`, `guided.photoRouteEnding` and
  `guided.choices.photo`. They stay in the files until the owner decides on the photo route (§7 b).
- **If the owner wants a line that says why there is no measurement card,** it is new wording for his reading. A
  candidate: "Bu ürünün şablonu yok; ölçüm kartı gösterilmiyor, çekim kaydedildi."

## 5. Parts

1. **Native:** `templateNone`, `setNoTemplate`, the rows, and the host tests.
2. **JS:** the controller, the screen, the parser, and jest.

Both are reviewed on their own and ship in one build. They conflict with the flow-modes Part 2 edits in
`guidedController.ts` (the mode gate at line 669), so whichever lands second rebases.

## 6. Out of scope

- Removing the flow modes. The turn detector.
- Uploading the bundle and the server's handling of a "none" manifest (WP6: a nullable `templateId` or reading
  `templateNone`).
- A generic material close-up request.
- The photo route's future.

## 7. Open questions for the owner

a. When the AI says the product has no template, the capture just goes on with no confirmation step. Is that right, or
   should he see and confirm it (that needs a new sentence)?
b. The "Fotoğrafla tara" choice and the photo-route note disappear from the guided flow. Remove the photo route from
   this screen for good?
c. A close-up that is not tied to a part (material or detail) for products without a template: wanted? It needs new
   wording and a new request type.
d. A no-template capture skips the wall/bottom confirm sheet, so its manifest says "not against a wall, bottom not
   visible". Should the sheet be shown anyway (approved strings) so the agent gets those facts?
e. After a no-template capture, is "Çekim bitti: N kare kaydedildi." enough, or does he want the candidate line of §4?

## Owner answers (2026-12-07)

- **(a)** When the AI finds no template, the capture continues on the generic plan without asking the vendor.
- **(b)** The "Fotoğrafla tara" photo-route choice is removed from this screen. The photo route stays where it is
  elsewhere in the app ("Ürününü 3D tara").
- **(c)** There is no part-independent close-up. Nothing new is added, so there is no new wording.
- **(d)** No-template captures show the wall and bottom confirm sheet, the same sheet templated products show.
- **(e)** The existing "Çekim bitti: N kare kaydedildi." is enough as the result line.
