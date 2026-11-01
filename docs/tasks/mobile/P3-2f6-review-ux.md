# P3-2f6 — Opening review UX after the owner's phone test

Status: spec **rev 2**, 2026-11-01. Rev 1 architect review: APPROVE WITH CHANGES (F1–F15 plus 7 code-claim fixes),
applied here. Follow-up to [P3-2f-opening-review.md](P3-2f-opening-review.md) (2f0–2f5 committed). Branch:
`feature/p3-0-home-model`. Source: the owner's phone test of the home review ("Ev taraması",
`apps/mobile/src/app/rooms/home-review.tsx`), its "Açıklıklar" sheet (`capture/HomeRoomOpenings.tsx`) and the shared
editor (`capture/OpeningList.tsx`). His phone runs the EN UI, so every string is given in TR and EN.

Owner feedback, in short: wall numbers mean nothing on the plan; edits have no visible effect; the frame hint is unclear;
"Save your changes first." is confusing; "Hide this opening" looks like text; "Other" was not accepted as the room type;
the door-link count did not change after adding a door; a door was missing in the Storage room; added doors can overlap
furniture; scanned openings must not be resized with the room.

**Rev 2 changelog** (architect review of rev 1; orchestrator decisions on Q1–Q5 in §13)
- F1: the editor preview is a fixed header outside the `ScrollView`; it shrinks to about 130 pt while the keyboard is
  shown; phone step added (§4.1, §12).
- F2: one `selectedWall` precedence rule; the stroke-8 emphasis only with `wallNumbers`; snapshot tests for the
  configurator and the capture-check highlight (§3.1, §3.2).
- F3, F4: merge is disabled only for a non-finite field, an invalid split, or a blocking error other than an `OVERLAP`
  with that neighbour; substitution by id (else checked index), `partsBlocked` refusal, store path, link warning
  (§5.2).
- F5, F6: neighbour hints computed with `spaceToHome` on local points (no `openingFrame` reuse), a ±0.35 m skip band
  against the live draft, an optional width for the add flow, a wall-line distance rule, rotated and 3-room fixtures
  (§8.2).
- F7: object overlap in wall coordinates, clipped against the opening's span and depth band (deeper for inward-swinging
  doors), area threshold (§9).
- F8, F9: wall badges hidden on short walls, radius in screen points; wall-start dot drawn last; arrowhead mandatory;
  offset dimension rules (§3.1).
- F10, F11: steppers rounded to 1 mm, limit by applying the step, announced, own row, revision bump; wall chips
  disabled style, scroll into view, radiogroup (§4.2).
- F12, F13: ledger-chip limits documented, more tests (§6); generic drop badge, all four drop causes (§8).
- F14: tests scoped with `within(capture-opening-preview)`, 2f2–2f4 tests stay green, missing tests added; new part
  order (§12).
- F15: `hideHelp` and `planHelp` texts (§3.3, §5.3).
- Code-claim fixes: §3.2 single-room picker location and `selectedWall` already used for the level wall (§3.1/§3.2);
  §2 home upload ("only `payload` is used" was wrong); §2 opening import (all drop paths, line ranges); §6.2 citation for
  the room name; §8.2 `openingFrame` and `addStateOnWall` width (both did not exist as described); §5.2 "the draft is
  already validated" (a draft overlapping its neighbour is blocking).

## 1. Goal, non-goals
**Goal:** in both opening reviews (home sheet and single-room capture review, which share `OpeningList` /
`OpeningEditor`), the user can see which wall is which, sees each edit on the plan while typing, and gets plain texts.
The room-type and door-link findings are fixed or explained.

**Non-goals:**
- drag handles on the plan (ClickUp z8tj1htfkb); only steppers here (§4.2); no slider (Q5);
- connection matching for doors added in review (P3-2f Q5, P3-3); only the text changes (§7);
- a server `STORAGE` room type (Q1: no migration; later ClickUp task);
- new geometry rules for scanned openings (§10).

## 2. Verified code state (2026-11-01, this branch)
| What | Where | Finding |
|---|---|---|
| Plan canvas props | `apps/mobile/src/rooms/FloorPlanCanvas.tsx:31-44` | `selectedWall` (one index), `highlightOpeningId` (one id), `highlightObjectId` (one id), `objects`, `invalidEdges`, `onWall(index, along)`. No wall numbers, no wall-start marker, no dimension line |
| Wall labels | `FloorPlanCanvas.tsx:20-30, 112-120` | each wall gets **only its length** ("5,00 m", `configurator.metres`); the label padding assumes about 7 characters (`:61-64`) |
| Selected wall | `FloorPlanCanvas.tsx:117` | `selectedWall` draws the wall copper (`colors.copper[600]`), otherwise ink; width 5 either way |
| Other `selectedWall` callers | `app/rooms/configurator.tsx:141`; `rooms/captureCheckText.ts:54-58`; `app/rooms/capture-review.tsx:122` | the configurator's selected wall, the capture-check highlight of a wall issue, and in the capture review the **level wall** (`level.level?.wallIndex`) |
| Highlighted opening | `FloorPlanCanvas.tsx:137-140` | copper 600 and stroke 8 for `highlightOpeningId`, else copper 500 |
| Corners | `FloorPlanCanvas.tsx:144` | all corners look the same in a closed polygon; only `!closed` gives vertex 0 a larger dot; corners are drawn after walls and openings |
| Sheet plan | `capture/HomeRoomOpenings.tsx:202-207, 213-217` | the plan is built from the **draft list**, with `capturedObjects: []` (`:205`) and `highlightOpeningId` of the selected row; no `selectedWall` |
| Wall picker placement | `HomeRoomOpenings.tsx:213-222`; `capture/OpeningCorrections.tsx:25-30`; `capture-review.tsx:120` | home sheet: plan, list, then picker in one `ScrollView`. Single-room review: the plan is in `capture-review.tsx`, the picker in `OpeningCorrections` after its list, so they are in different components |
| Editor is a modal | `capture/OpeningList.tsx:329-333` | `OpeningEditor` is a bottom-sheet `Modal` with `maxHeight: '90%'` over a scrim, wrapped in `KeyboardAvoidingView`. While editing, the sheet's plan is covered |
| Editor draft | `OpeningList.tsx:221, 233-237` | the editor keeps `draft` locally and already builds the `candidate` list (the other openings plus the draft or its split parts), but nothing draws it |
| Wall field | `OpeningList.tsx:348-351`; `rooms/OpeningEditors.tsx:22-43` | the wall is a `Choice`: a button that opens a second modal list of "Wall 1…n" |
| Width / offset | `OpeningList.tsx:294-304, 360, 367-368`; `OpeningEditors.tsx:11-17` | typed `LengthField`s; the width field's key is `width-${revision}`, the offset's `offset-${wallIndex}-${width}-${revision}`; offset label `configurator.offset` = "Başlangıç mesafesi (m)" / "Offset (m)" (`tr.json:729`, `en.json:732`) |
| Frame hint | `OpeningList.tsx:375`; `tr.json:1115`, `en.json:1118` | always shown, after the swing field, far below the width field |
| Merge gating | `OpeningList.tsx:236-240, 319-326, 391-415`; `tr.json:1140`, `en.json:1143` | neighbours come from the stored `openings`; merge is disabled while `draftChanged`; text "Önce değişiklikleri kaydet." / "Save your changes first." The editor's button is `capture.native.done` = **"Bitir"** / "Done" (`tr.json:1235`, `en.json:1238`) |
| Merge rule | `capture/openingEdits.ts:213-240` | `mergeReviewOpenings` needs the pair adjacent (`NOT_ADJACENT`), refuses two linked (`CONNECTED`) and a linked one taking a breaking type (`CONNECTED_KIND`), keeps the wider one's kind, drops `captureConfidence`, and returns `INVALID` when the merged opening has a blocking issue |
| Merge bindings | `HomeRoomOpenings.tsx:146-169`; `capture/store.ts:260-275` | `onMerge(a, b)` merges the bound list by index; the sheet bindings read `draft` from the render closure |
| Hide button | `OpeningList.tsx:422-426`; `ui/Button.tsx:5, 17-21` | `variant="ghost"`: transparent, no border, ink text. Variants are only primary, secondary, ghost, danger |
| Chip | `ui/Chip.tsx:5-12` | `accessibilityRole="button"` with `selected` state, props spread after (role can be overridden); no disabled style; `ChipRow` is a horizontal `ScrollView` without a ref |
| Room type chips | `capture/homePlacement.ts:23-38` | `storage` **and** `other` both map to `{ kind: 'OTHER', roomType: null }` (`:36-37`) |
| Chip from space | `homePlacement.ts:43-48`; `capture/homeReview.ts:154-155` | `spaceChip` returns the **first** chip with the same kind and roomType; for `OTHER` + `null` that is always `storage`. The review model uses it for every saved room and ignores the ledger's chip. The name comes from the server room first |
| Room edit | `app/rooms/home-review.tsx:68-69, 197-212, 404, 407, 417-422, 488-494, 510-514` | the editor opens with `chip = room.chip`; the card shows `room.chip`'s label; a chip different from `room.chip` is sent with `updateHomeSpace(chipSpace(chip))`; `ledgerChange` shows `common.error` on a failed ledger write |
| Ledger chip | `capture/homeUploader.ts:45-53, 240-262, 641, 751-761` | `LedgerRoom.chip` is kept after upload; `reconcileLedger` rebuilds an invalid stored ledger from the files and re-reads the chip only from a file that still has its scan; the default room name is set once at upload from the ledger chips (`:641`); every `updateHomeLedger` forces an upload pass |
| Space ownership | `capture/homeCapture.api.ts:40-44` | a chip change through `updateHomeSpace` hands the space to the user (`captureManaged = false`) |
| Door-link count | `home-review.tsx:246-248`; `homeReview.ts:184`; `tr.json:1007-1008`, `en.json:1010-1011` | counts every `DOOR` / `OPENING` connection, **stale ones included**; text "{{count}} kapı bağlantısı bulundu" / "{{count}} door links found" |
| Connections | `homeUploader.ts:392-436`; `capture/homeDoors.ts:72, 112-140`; P3-2f §11 R4 | links are made only by the capture layout PUT, which does not run after unlock (except "Tekrar dene"). A pair needs two openings, one per room, mutual nearest |
| Opening import | `capture/normalizeCapture.ts:296-364, 452-459` | per room, a RoomPlan door, window or opening is dropped and counted (`openingsDropped`) when: its width **or height** is outside 0.3–6 m (`:306-309`); no wall within 10° and 0.3 m of its centre (`:316-343`); it is wider than the matched wall or lies off it (`:344-353`); the 2f0 overlap sweep drops a part below 0.30 m (`:452-454`); or it falls outside the top-20 cut (`:455-459`) |
| Home upload | `homeUploader.ts:631-634` | `normalizeCapture(file.scan)` gives `input`, `meta` (its `frame` is used) and `warnings`; the `warnings` are **never read**, so an `OPENINGS_DROPPED` in a home scan is not shown or stored |
| Raw scan | `capture/homeCapture.ts:47`; `homeUploader.ts:291, 613-616` | after upload the room file becomes a tombstone without `scan`, so the RoomPlan input of an uploaded room cannot be inspected later |
| Per-room build | `modules/capabilities/ios/HomeCaptureHost.swift:508-534` | each room is built once by `RoomBuilder` from its own `CapturedRoomData`; the live preview is not the built result |
| Home frame | `homeReview.ts:102-112` | room-local points go to the home frame with `spaceToHome(space, level.elevation, p)` |
| Add flow | `OpeningList.tsx:61-67`; `openingEdits.ts:143-150, 184-187` | `addStateOnWall(input, openings, mode, wallIndex, along?)` and `newReviewOpening(…, wallIndex, mode, along?)` take **no width**; the width comes from `defaultOpeningSize` |
| Objects | `packages/scene-schema/src/index.ts:166-181`; `normalizeCapture.ts:463-495`; `scene-engine/src/geometry.ts:34` | objects carry centre `position.x/z`, bottom `position.y`, `width/depth/height`, `rotationY`, `visible`; `footprintCorners` gives the four floor corners |
| Resize keeps widths | `packages/scene-engine/src/wallSpans.ts:40-61` | `remapWallSpans` changes only `offset` (`:59`); width is spread unchanged |

## 3. Part P3-2f6a — wall numbers, highlight, wall start on the plan
### 3.1 `FloorPlanCanvas` (opt-in props, other callers unchanged)
- **`wallNumbers?: boolean`.** Each wall gets a round badge with its number (`wall.index + 1`) at the wall's midpoint,
  moved inward by `0.3 m` (clamped so it stays inside a narrow room). White fill, ink border, ink text; the selected
  wall's badge has copper fill and white text. `testID="wall-number-{index}"`.
  - **Radius in screen points:** 12 pt, i.e. `12 * W / width` in SVG units (the same scaling as `labelFontSize`,
    `:61`). The reviews are not `freeform`, so zoom stays 1.
  - **Short walls:** the badge is hidden when the wall's on-screen length (`wall.length * scale`, SVG units) is below
    2.5 × the badge diameter. The wall chips (§4.2) and the picker rows still number every wall.
  - The length label stays as it is, so the label padding (`:61-64`) does not change.
- **Selected wall emphasis:** with `wallNumbers`, the selected wall is drawn with stroke 8 instead of 5 (width as well
  as colour, §11). Without `wallNumbers` the stroke stays 5, so the configurator (`configurator.tsx:141`) and the
  capture-check highlight (`captureCheckText.ts:58`) render exactly as today.
- **`wallStart?: number`** (a wall index): a filled copper dot (radius 9 pt, scaled as above) on that wall's start
  vertex and a **mandatory arrowhead** whose tip lies on the wall about 0.25 m along `wall.dir` from the start
  (`testID="plan-wall-start"`, `"plan-wall-start-arrow"`). Both are drawn **after** the corner circles (`:144`), so the
  corner dot does not cover them.
- **`offsetDimension?: { wallIndex: number; offset: number }`:** a thin copper line parallel to the wall at
  `+inwardNormal · 0.2 m`, from the wall start to `offset` along the wall, with arrowheads at both ends and its length
  as text ("1,20 m", `configurator.metres`; `testID="plan-offset-dimension"`). Skipped when the offset is non-finite or
  below 0.02 m.
- **`highlightObjectIds?: string[]`** next to the existing single id (for §9): each listed object gets the copper
  stroke of `:104-105`.
- Pure helpers in `rooms/canvasTransform.ts`, unit-tested without SVG: `wallBadgePoint(wall, polygon, scale)`,
  `wallBadgeVisible(wall, scale, svgPerPoint)`, `wallStartArrow(wall)`, `offsetDimensionPoints(wall, offset)`.

### 3.2 Wiring
- **`selectedWall` precedence** (both reviews): the selected opening's wall > the add-flow wall (picked, or
  `noRoomWall`) > the level wall (`capture-review.tsx:122`, single-room only). One helper
  `reviewSelectedWall({ selectedOpening, adding, levelWall })` in `capture/openingReview.ts`.
- **Home sheet** (`HomeRoomOpenings.tsx:213-217`): `wallNumbers`, the precedence above, and `objects` = the room's
  visible `capturedObjects` (today `[]`, `:205`), so the plan shows the wardrobe a door may hit (§9). `Loaded`
  (`:19-24`) gets `objects`.
- **Add flow, home sheet:** the wall picker is rendered **directly under the plan**, above `OpeningList` (today after
  it, `:219-222`), so the plan numbers and the "Duvar 1 · 5,00 m" rows are on one screen.
- **Add flow, single-room review:** the plan lives in `capture-review.tsx:120`, the picker in
  `OpeningCorrections.tsx:29-30` after its list. `OpeningCorrections` gets a `renderPicker?: 'inline' | 'none'` prop;
  the review screen renders the `OpeningWallPicker` itself directly under its plan (it already owns `adding`,
  `OpeningCorrections.tsx:15-17`) and passes `'none'`.
- **Single-room review plan:** `wallNumbers` and the precedence above.

### 3.3 Strings
- New help line under the plan in both reviews, `capture.openings.planHelp`: "Plandaki numaralar duvar numaraları.
  Seçili duvar kalın çizilir; ● ve ok duvarın başını ve yönünü gösterir." / "The numbers on the plan are the wall
  numbers. The selected wall is drawn thicker; ● and the arrow show where the wall starts and which way it runs."

### 3.4 Tests (Jest, `capturePlan.test.tsx`, a new `canvasTransform` case)
- `wallNumbers` renders `wall-number-*` with texts "1…n"; absent without the prop;
- a 0.4 m wall in a 6 m room has no badge; its wall chip still exists (§4.2);
- the badge point lies inside the polygon for a 1.0 m × 4 m room; its radius scales with `W / width`;
- the arrow tip lies on wall `wallIndex` (distance to the segment < 1e-6), 0.25 m from its start, for a rotated,
  non-rectangular polygon; the dot and arrow come after `plan-corner-*` in render order;
- `offsetDimension` end is at `start + dir · offset + inwardNormal · 0.2` on a rotated, non-rectangular polygon; no
  dimension for offset 0.01 m;
- stroke 8 only with `wallNumbers`; **snapshot tests** of the configurator plan (`configurator.tsx:141`, selected
  wall) and of a capture-check wall highlight (`captureCheckText.ts:58` → `selectedWall`) show stroke 5 unchanged;
- precedence: a selected opening on wall 2 with the level wall 0 → wall 2; add-flow wall 3 without a selection → 3;
  neither → the level wall.

## 4. Part P3-2f6b — live preview inside the editor
### 4.1 Preview header in `OpeningEditor`
- A **fixed header** at the top of the editor sheet, **outside** the `ScrollView` (`OpeningList.tsx:333`), so it stays
  in view while the fields scroll: a `FloorPlanCanvas` drawn from **`candidate`** (`:235`), so every keystroke, kind,
  wall, anchor, split or whole-wall change is redrawn at once. `testID="capture-opening-preview"`, `aria-hidden` like
  the sheet plan.
  - **Height:** about 210 pt normally (width chosen from the height, the canvas keeps its 600:480 ratio, centred).
    While the keyboard is shown it shrinks to about **130 pt**: `Keyboard.addListener('keyboardWillShow' /
    'keyboardWillHide')` on iOS, `keyboardDidShow` / `keyboardDidHide` on Android, removed on unmount.
  - document: the editor's `polygon` and `ceilingHeight`, openings = `candidate` with ids (`id ?? 'draft-{i}'`);
  - `highlightOpeningId` = the edited opening (in split mode the kept part);
  - `wallNumbers`, `selectedWall = wallStart = draft.wallIndex`, `offsetDimension` of the draft (of the kept part in
    split mode);
  - `objects` (new optional editor prop, §9) and `highlightObjectIds` of the overlap warning.
- A non-finite value while typing ("1," → NaN) draws the room without that opening (existing guard,
  `FloorPlanCanvas.tsx:123`).
- A text line under the preview, `capture.openings.previewSummary`: "Duvar {{wall}} · başından {{offset}} m · genişlik
  {{width}} m" / "Wall {{wall}} · {{offset}} m from the start · {{width}} m wide". Not a live region.

### 4.2 Wall and measures
- **Wall:** the `Choice` modal (`:348-351`) is replaced by a `ChipRow` of chips "Duvar 1" … "Duvar n"
  (`testID="capture-opening-wall-chip-{i}"`). A tap calls `setWall` (`:286-293`) at once, so the preview moves the
  opening and highlights the wall: the "highlights as I move through the list" request.
  - container: a `View` with `accessibilityRole="radiogroup"` and label `configurator.wall`;
  - chips: `accessibilityRole="radio"`, `accessibilityState={{ selected, disabled }}`, label "Duvar 2, 3,40 m" /
    "Wall 2, 3.40 m";
  - `Chip` gets a **disabled style** (ink 100 background, ink 500 text, no press opacity) for `disabled` (read-only
    sheet);
  - the selected chip is **scrolled into view** on mount and on change: `ChipRow` takes an optional ref, each chip's
    `onLayout` x is kept, and `scrollTo({ x })` runs for the selected one.
- **Offset label and help:** the offset field's label becomes `capture.openings.offsetLabel` "Duvarın başından uzaklık
  (m)" / "Distance from the wall start (m)" (the shared `configurator.offset` stays for the configurator), with a help
  line `capture.openings.offsetHelp`: "Duvarın başı planda ● ile işaretli. Ok, açıklığın başlangıcına kadar olan bu
  uzaklığı gösterir." / "The wall start is marked ● on the plan. The arrow shows this distance to where the opening
  begins."
- **Steppers:** a row of "−5 cm" / "+5 cm" buttons on **its own line under** the width field and under the offset
  field (`testID="capture-opening-{width|offset}-{minus|plus}"`, `size="sm"`, `variant="secondary"`, ≥ 44 pt).
  - offset: `setOffset(round1mm(draft.offset ± 0.05))`; width: `setWidth(round1mm(draft.width ± 0.05))` (same anchor
    rule as typing, `resizeAnchored` from `base`); `round1mm = (v) => Math.round(v * 1000) / 1000`;
  - **limit:** a button is disabled when applying its step (through the same `editedOpening` / `resizeAnchored` call)
    would not change the value; also when the field is non-finite;
  - **every step bumps `revision`**, so the field shows the new value;
  - **announced** through VoiceOver: `capture.openings.stepAnnounce` "{{label}}: {{value}} m" (label = "Uzaklık" /
    "Distance", "Genişlik" / "Width"), via `announce`;
  - labels: "Uzaklığı 5 cm azalt" / "Decrease the distance by 5 cm", "Uzaklığı 5 cm artır" / "Increase the distance by
    5 cm", "Genişliği 5 cm azalt" / "Decrease the width by 5 cm", "Genişliği 5 cm artır" / "Increase the width by 5 cm".
- No slider (Q5).

### 4.3 Tests (`openingAddMerge.test.tsx`, `openingReview.test.tsx`)
All preview queries are scoped with `within(getByTestId('capture-opening-preview'))`, because the sheet plan below
renders the same `opening-stroke-*` / `wall-number-*` test ids.
- typing a width redraws the edited stroke in the preview at the new span; the sheet list is unchanged until "Bitir";
- a wall chip moves the preview opening and sets `selectedWall`; chips expose `radio`, `selected`, `disabled`; the
  container is a `radiogroup`; `scrollTo` is called for the selected chip;
- `+5 cm` on the offset: field text, dimension end, value rounded to mm (1.2 + 0.05 → 1.25, not 1.2500000000000002),
  one announcement; at the wall end the button is disabled;
- `+5 cm` on the width with the centre anchor grows both sides by 2.5 cm;
- the preview shrinks on a mocked `keyboardWillShow` and grows back on hide; listeners removed on unmount;
- NaN while typing draws no stroke and no crash;
- the existing 2f2–2f4 editor tests (`openingReview.test.tsx`, `openingAddMerge.test.tsx`, `homeCaptureScreens.test.tsx`)
  still pass; tests that opened the wall `Choice` move to the chips.

## 5. Part P3-2f6c — texts and buttons
### 5.1 Frame hint (`capture.openings.frameHelp`, moved directly under the width field)
- TR: "RoomPlan kapı ve pencereleri kasanın iç kenarından iç kenarına ölçer. Metreyle kasa dahil ölçtüysen iki yandaki
  kasa payını çıkar."
- EN: "RoomPlan measures doors and windows between the inner edges of the frame. If you measured with a tape including
  the frame, subtract the frame on both sides."

### 5.2 Merge applies the draft (decided, Q2)
The merge button applies the editor's draft and merges in one atomic update; the user no longer presses "Bitir" first.
Calling `onApply` then `onMerge` would not work: the sheet bindings read `draft` from the render closure
(`HomeRoomOpenings.tsx:149-169`). The draft is **not** always valid on its own: a draft widened into its neighbour has a
blocking `OVERLAP` (`OpeningList.tsx:236-240`), and that is exactly a case the merge should resolve.
- **Neighbours and preview** come from `candidate` (draft in place), not from the stored list (`:324-326`): a draft
  moved next to another opening offers that merge; one moved away no longer offers the old one.
- **Disabled only** (F3) when a field is non-finite, in split mode or with an invalid split, in the add flow, or with a
  blocking error **other than an `OVERLAP` between the draft and that neighbour**. In every other case
  `mergeReviewOpenings` decides; its `INVALID` / `CONNECTED` / `CONNECTED_KIND` reasons are shown as today
  (`:396-398, 412-413`).
- **Signature:** `onMerge(a, b, edited?: CapturedOpening & { id?: string })`; `edited` replaces opening `a` before the
  merge, in the same state update (F4):
  - **Home sheet:** find the target by `edited.id`; without an id, use index `a` only after checking that `draft[a]`
    is still the editor's original opening (same JSON as `original`), else refuse. Then refuse when the substituted list
    has a blocking issue on `a` (`partsBlocked`), **except** an `OVERLAP` with `b`. Then `mergeReviewOpenings` on the
    substituted list.
  - **Capture store** `mergeOpenings` (`store.ts:260-275`): apply `edited` at index `a` first (same checks), with
    `openingEdited[a] = true` and `meta.openings[a]` kept but its `confidence` dropped; then merge as today, all in its
    one `setState` (R7 unchanged).
- The linked-move warning (`linkMoved`, `:400`) compares the merged result with the **stored** linked opening, not the
  draft.
- Kind: the merge keeps the wider one's kind (`openingEdits.ts:222, 233`). A kind just chosen on the narrower one is
  lost, so each merge button shows the result: `capture.openings.mergeResult` "Birleşince: {{kind}} · {{width}} m" /
  "After merging: {{kind}} · {{width}} m" (visible line and `accessibilityHint`).
- `capture.openings.mergeSaveFirst` is removed from both locales.

### 5.3 "Hide this opening" as a real button
- New `ButtonVariant` `'dangerOutline'` (`ui/Button.tsx:5, 17-21`): white background, 1 pt border and text in
  `colors.danger` (`#b3261e` on white ≈ 6.5:1); disabled looks like a disabled secondary.
- The hide button (`OpeningList.tsx:422-426`) uses it, `block`, after the measures and before "Bitir", with
  `spacing[4]` above it. The confirm step's `danger` button stays (`:429-431`).
- Help line under it, `capture.openings.hideHelp`: "Gizlenen açıklık planda ve 3B’de duvar olarak görünür. Gerekirse
  yeniden ekleyebilirsin." / "A hidden opening shows as plain wall in the plan and in 3D. You can add it again if
  needed."

### 5.4 Tests
- the frame text is rendered right after `capture-opening-width`;
- **widen into the neighbour, then merge:** width edit makes an `OVERLAP` with the neighbour; the merge button stays
  enabled; one `onMerge(a, b, edited)` call; the result spans both, with the edited width;
- merge disabled for NaN width, in split mode, and for a blocking `FIT` / `RANGE` error; enabled for `OVERLAP` with
  that neighbour; an `OVERLAP` with a third opening disables it;
- neighbour list follows the draft's wall and offset;
- sheet binding: substitution by id; index fallback refused when `draft[a]` changed; store binding: `edited` applied,
  `openingEdited` and `meta.openings` consistent, no `confidence` left;
- the linked-move hint uses the stored linked opening;
- `mergeResult` text shows the wider one's kind;
- `capture-opening-hide` has the `dangerOutline` style (border colour `colors.danger`); `hideHelp` text present.

## 6. Part P3-2f6d — "Diğer / Other" room type not shown (bug)
### 6.1 Root cause
`storage` and `other` map to the same space values, `{ kind: 'OTHER', roomType: null }` (`homePlacement.ts:36-37`),
and `spaceChip` returns the **first** matching chip (`:43-48`), which is `storage`. `buildReviewModel` derives the chip
only from the server space (`homeReview.ts:155`). So:
- the save itself works: picking "Diğer" sends `updateHomeSpace(…, { kind: 'OTHER', roomType: null })`
  (`home-review.tsx:201-205`), which is what the owner found in the DB;
- after the refetch the card shows **"Depo / Storage"** (`home-review.tsx:407, 428`), so the choice looks rejected;
- reopening "Düzenle" preselects **Depo** (`chip = room.chip`, `:417-422`); "Diğer" is never preselected for any room;
- picking "Diğer" again counts as a change (`'other' !== 'storage'`, `:512`) and sends the same values: a no-op PATCH,
  and the card again shows Depo.

The ledger already keeps the user's chip after upload (`homeUploader.ts:51-52`), but the review model does not read it.

### 6.2 Fix (client only; Q1: no migration)
- `spaceChip(kind, roomType, preferred?)`: when `preferred` maps to the same `{ kind, roomType }` (`chipSpace`), return
  it. Without a matching `preferred`, an ambiguous pair returns the **generic** chip: `OTHER` + `null` → `other`. A room
  scanned as Depo still shows "Depo" in its **name**: the default name is set once at upload from the ledger chips
  (`homeUploader.ts:641`, `roomName`, `homePlacement.ts:126-140`) and the card shows the server name first
  (`homeReview.ts:154`).
- `buildReviewModel` passes the ledger chip: `spaceChip(space.kind, space.roomType, room.chip)` (`homeReview.ts:155`).
- Room save (`home-review.tsx:197-212`): after a successful save with a chip, write it to the ledger
  (`ledgerChange(ledger => { ledger.rooms[i].chip = patch.chip })`). When the old and new chip map to the same space
  values (`storage` ↔ `other`), skip `updateHomeSpace` and only write the ledger. A name change in the same save is
  still sent (`renameHomeRoom`).
- **Limits (accepted, F12):**
  - **device only:** the ledger lives on this phone; another device or the web shows the generic `other`;
  - **lost on rebuild:** `reconcileLedger` rebuilds an unreadable stored ledger from the room files
    (`homeUploader.ts:240-262`), and uploaded tombstones carry no chip, so the choice falls back to the generic chip;
    the same happens once a saved room's file still had its scan (failed mark, `:613-616`, chip re-read at `:259-261`);
  - **upload pass:** each `updateHomeLedger` forces an upload pass (`homeUploader.ts:751-761`); harmless after unlock
    (nothing pending, no PUT), but it runs;
  - **captureManaged kept:** a ledger-only change (`storage` ↔ `other`) sends no PATCH, so the space keeps
    `captureManaged` as it was; a real chip change still hands it to the user (`homeCapture.api.ts:40`).
- A durable `RoomType.STORAGE` becomes a later ClickUp task (Q1). No string change.

### 6.3 Tests
- `homePlacement.test.ts`: `spaceChip('OTHER', null)` → `other`; with `preferred: 'storage'` → `storage`; a
  `preferred` that does not match (`bedroom`) is ignored. The existing cases at `:122-123` stay valid.
- `homeReview` model: ledger chip `other` + server `OTHER/null` → `chip: 'other'`; no ledger chip → `other`.
- `homeCaptureScreens.test.tsx`:
  - a Storage room → pick Diğer → no `updateHomeSpace`, ledger chip `other`, card shows "Diğer", reopening
    preselects Diğer;
  - a Bedroom room → pick Diğer → PATCH `OTHER/null`, ledger chip `other`, card shows "Diğer";
  - **name and chip together** (Storage → Diğer plus a new name): `renameHomeRoom` called, no `updateHomeSpace`, ledger
    chip written, card shows the new name and "Diğer";
  - **ledger write fails** (mocked `updateHomeLedger` rejects): `common.error` toast, the card shows the generic
    `other` for `OTHER/null`.

## 7. Part P3-2f6e — door-link text (decision: text, not a live count)
Decision: **explain, do not recount.** Links are made only by the capture layout PUT (P3-2f R4, Q5); a door added in
review has no `HomeConnection`, and making one needs P3-3's matching and a USER-connection write.
- `homeReview.ts:184`: count only **non-stale** `DOOR` / `OPENING` connections (a hidden linked door makes its
  connection stale).
- `capture.home.review.doorLinks_one/_other` (`tr.json:1007-1008`, `en.json:1010-1011`): "{{count}} kapı bağlantısı
  (taramadan)" / "{{count}} door link (from the scan)", "{{count}} door links (from the scan)".
- New `capture.home.review.doorLinksNote`, under it (`testID="home-review-doors-note"`): "Burada eklediğin kapılar
  henüz bağlantı oluşturmaz." / "Doors you add here don't create links yet."
- The same note under "Açıklık ekle" in the home sheet only: new optional `OpeningList` prop `addNote?: string`
  (`testID="capture-opening-add-note"`); the single-room review passes none.
- Tests: a stale connection is not counted; a STAIR connection is not counted; the note is shown; `addNote` only in the
  home sheet; the count text in TR and EN, `_one` and `_other`.

## 8. Part P3-2f6f — door missing on one side (Storage / Gym)
### 8.1 Finding
No code path keeps a shared door on only one side on purpose:
- each room is built and normalized **on its own** (`HomeCaptureHost.swift:508-534`; `normalizeCapture.ts:296-364`);
- the 2f0 overlap sweep sees one room's openings only (`normalizeCapture.ts:452`);
- `homeDoors.captureConnections` only pairs openings that both rooms have; it never removes one
  (`homeDoors.ts:112-140`).

So the Gym kept its side of the door and the Storage scan had none after import. The possible causes cannot be told
apart with the current data:
1. `RoomBuilder`'s final result for Storage had no door, though the live view showed one (`HomeCaptureHost.swift:522`);
2. `normalizeCapture` dropped it, through one of four paths:
   - **size:** width or height outside 0.3–6 m (`:306-309`);
   - **wall match:** no wall within 10° and 0.3 m of its centre (`:316-343`), or wider than the matched wall / off it
     (`:344-353`); likely in a small storage room whose door wall is short or broken up;
   - **overlap sweep:** trimmed below 0.30 m by the 2f0 sweep (`:452-454`);
   - **top-20 cut** (`:455-459`); unlikely for a small room.

It cannot be checked afterwards: the home uploader never reads `normalizeCapture`'s `warnings`
(`homeUploader.ts:631-634`), so an `OPENINGS_DROPPED` is not shown or stored, and the raw scan is gone after upload
(`homeCapture.ts:47`). Not a door-sharing bug, but a silent drop.

### 8.2 Fix
- **Keep the warning.** `LedgerRoom` gets `openingsDropped?: number` from `normalized.warnings`
  (`OPENINGS_DROPPED.params.count`) at upload (`homeUploader.ts:631-634`). The room card shows a new badge
  `openingsDropped` with a **generic** text: "{{count}} açıklık alınamadı" / "{{count}} openings could not be
  imported", hint "Taramadaki bazı kapı ya da pencereler alınamadı. Eksikse Açıklıklar’dan ekle." / "Some doors or
  windows in the scan could not be imported. If one is missing, add it under Openings." Losing the badge when
  `reconcileLedger` rebuilds the ledger is accepted (F13).
- **Neighbour hint.** Pure `neighbourDoorHints(home, spaceId, roomOpenings)` in `homeReview.ts`, where `roomOpenings`
  is the sheet's **live draft** (F6b), so a door added there removes its hint at once:
  - **coordinates (F5):** every point goes through `spaceToHome(space, level.elevation, p)` on room-local points, as
    `homePolygon` does (`homeReview.ts:102-112`): this room's wall endpoints, and for each other door its local end
    points `start + dir · offset` and `start + dir · (offset + width)` on its own wall, plus that wall's endpoints. All
    math (direction, distances, projection) is done in the home frame. `homeDoors.openingFrame` is not reused;
  - **candidates:** DOOR / OPENING of another space on the same level (`|floorY − floorY'| ≤ DOOR_MATCH.level`) that is
    not in a live (non-stale) connection;
  - **this wall:** parallel (`|cos| > DOOR_MATCH.parallel`), the other door's **wall line** within `DOOR_MATCH.centre`
    of this wall line, measured perpendicular at the door centre (F6d; a door in a room behind a corridor is
    excluded), and the door centre's projection inside this wall: `along` and the door's `width`;
  - **skip band (F6a):** no hint when any DOOR or OPENING of `roomOpenings` on that wall overlaps
    `[along − w/2 − 0.35, along + w/2 + 0.35]` (0.35 = `DOOR_MATCH.tangential`);
  - result `{ wallIndex, along, width, roomName }`; thresholds as in `DOOR_MATCH` (Q3).
  - **placed rooms only (review fix):** a space whose ledger room has no layout placement (`unplaced` badge) gives
    and gets no hints, because its walls sit at an arbitrary origin. `placedSpaceIds(view, home)` passes the set in;
    spaces of other scans (not in this ledger) count as placed. Limit: an unplaced room with a really missing door
    shows no hint until it is placed.
- **Add flow with a width (F6c):** `addStateOnWall(input, openings, mode, wallIndex, along?, width?)` and
  `newReviewOpening(…, along?, width?)` get an optional `width`. It is used when it fits a free span on that wall
  (centred on `along`, nudged as today); otherwise the width falls back to `defaultOpeningSize` (`openingEdits.ts:143`).
  Existing callers pass none.
- In the home sheet, above the list, one line per hint (`testID="home-openings-neighbour-door-{n}"`):
  "{{room}} odasında bu odanın {{wall}}. duvarına yakın bir kapı var. Bu odada eksik olabilir." / "{{room}} has a door
  close to wall {{wall}} of this room. It may be missing here." and a button "Buraya kapı ekle" / "Add a door here"
  (`addStateOnWall(input, draft, 'opening', wallIndex, along, width)`), followed by the §7 note.
- The room card shows "Komşu odada eşleşmeyen kapı var" / "A neighbouring room has an unmatched door" when the server
  openings give hints (`ReviewRoom.neighbourDoors`).
- **Tests:**
  - two rooms sharing a wall, door only in A → hint for B on the right wall, `along` and `width`; fixtures with
    placement `rotationY` **90°** and **37°** give the same wall and `along` (±1 mm);
  - a door already in B inside the ±0.35 m band → no hint; one 0.5 m outside the band → hint;
  - the hint disappears after "Buraya kapı ekle" + "Bitir" (live draft);
  - a door in a live connection → no hint; another level → no hint; a door on a perpendicular wall → no hint;
  - **3-room test:** A | B | C in a row, door on A's wall facing B and a door in C's wall facing B's far wall more than
    0.6 m from it → B gets the A hint only;
  - `addStateOnWall` with a width that fits → that width; one that does not fit → `defaultOpeningSize`;
  - `openingsDropped` reaches the ledger and the badge; a fixture with a door wider than its wall shows it.

## 9. Part P3-2f6g — added or moved opening against a captured object (warning only)
- Pure `objectsAgainstOpening(polygon, opening, objects)` in `capture/openingEdits.ts`, in **wall coordinates**:
  `u = (p − start) · dir` (along) and `v = (p − start) · inwardNormal` (depth into the room):
  - objects: the visible ones the plan shows (in the single-room review without those converted to structures, as
    `capture-review.tsx:120`);
  - footprint: `footprintCorners({ cx: x, cz: z, width, depth, rotationY })` mapped to (u, v), a convex quad;
  - **clip** it (Sutherland–Hodgman) against the rectangle `[offset, offset + width] × [−0.15, D]`:
    - `D = 0.15` m for WINDOW, OPENING, and a DOOR with swing `NONE` or `OUTWARD_*`;
    - `D = opening.width` for a DOOR with `INWARD_*` swing (the leaf sweeps that depth);
  - **warn** when the clipped area exceeds `0.01 m²` and the object's height range `[y, y + height]` overlaps
    `[sill, sill + height]` by more than 0.05 m (a low cabinet under a window does not warn).
- Shown in the editor (`testID="capture-opening-object-warning"`) only for an **added** opening or one whose wall,
  offset, width or swing differs from the stored one (Q4); non-blocking, "Bitir" stays enabled.
- Text `capture.openings.objectOverlap`: "Bu açıklık duvar önündeki {{objects}} ile çakışıyor olabilir. Doğruysa böyle
  bırakabilirsin." / "This opening may overlap the {{objects}} in front of the wall. If that's right, you can leave it."
  Names from `captureCategoryName(category, undefined, locale, rawCategory)`, joined with ", "; fallback
  `capture.openings.objectFallback` "eşya" / "item".
- The sheet plan shows the objects (2f6a); once 2f6b is in, the preview highlights them (`highlightObjectIds`). Spoken
  once per change of the overlapping set (`announce`), not on every keystroke.
- Data: `OpeningEditor` gets `objects?: CapturedObject[]`; the home sheet passes `Loaded.objects` (§3.2), the single-room
  review its plan objects.
- Tests: a wardrobe 0.6 m deep against wall 2 and a door added on its span → warning; door beside it → none; object
  0.5 m from the wall with a NONE door → none; the same object with an `INWARD_LEFT` 0.9 m door → warning; window with
  sill 0.9 m over a 0.8 m cabinet → none; **a 45° rotated object** whose bounding box reaches the span but whose
  footprint does not → none, and one whose corner enters the band by more than 0.01 m² → warning; hidden object →
  none; an untouched scanned door over a wardrobe → none; "Bitir" stays enabled.

## 10. Scanned openings on room resize (confirmation)
Current behaviour already matches the owner: P3-2f5 `remapWallSpans` moves only `offset` and never scales a width
(`scene-engine/src/wallSpans.ts:50-60`); no change in 2f6.

## 11. Accessibility
- The plans (sheet and preview) stay `aria-hidden`; every plan cue has a text path: wall chips speak number and length,
  `previewSummary` speaks wall, offset and width, the object warning and neighbour hints are text.
- Selection is shown by stroke width and badge fill, not by colour alone.
- Wall chips in a `radiogroup`: `accessibilityRole="radio"`, `accessibilityState={{ selected, disabled }}`; steppers
  ≥ 44 pt with the labels in §4.2, `disabled` at a limit, and the new value announced.
- New texts use `maxFontSizeMultiplier={MAX_FONT_SCALE}`. The editor modal keeps `accessibilityViewIsModal`.
- The `dangerOutline` hide button keeps `accessibilityRole="button"`; the danger colour on white ≥ 4.5:1.
- Merge result, object warning and "Add a door here" are announced once (`announce`), errors with `announceError`.

## 12. Parts and order
| Part | Work | Depends on | Reviewers |
|---|---|---|---|
| **2f6d** Other chip | §6 | — | code |
| **2f6e** link text | §7 | — | code |
| **2f6a** plan labels | §3: badges, emphasis with `wallNumbers`, `wallStart` + arrow, `offsetDimension`, `highlightObjectIds`, precedence, picker under the plan (both reviews), objects in the sheet plan | — | code, mobile UX, accessibility |
| **2f6c** texts + buttons | §5: frame text, merge applies the draft (uses `candidate`, which already exists), `dangerOutline` hide | 2f6a | code, mobile UX |
| **2f6b** live preview | §4: preview header, keyboard shrink, wall chips, offset label/help, steppers | 2f6a | code, mobile UX, accessibility |
| **2f6g** object warning | §9 (preview highlight once 2f6b is in) | 2f6a | code, mobile UX |
| **2f6f** missing door | §8: drop badge, neighbour hint, add width | 2f6a | code, mobile UX, iOS/capture |

Order: **2f6d and 2f6e first; then 2f6a; then 2f6c and 2f6b; 2f6g after 2f6a; 2f6f last.** Each part: half a day to a
day, and ends with the mobile Jest suite (including the existing 2f2–2f4 tests) and `tsc` green. The phone protocol runs
once after 2f6f (results in `P3-2f-validation.md`).

**Owner phone protocol:**
1. In a home sheet, find wall 3 on the plan by its number; select an opening and see its wall thick, the ● and arrow.
2. In the editor, type the offset and the width **with the keyboard open**: the preview stays visible (smaller) and
   follows each keystroke; then use ±5 cm and hear the new value with VoiceOver.
3. Move the opening to another wall with the chips; the selected chip stays in view.
4. Widen an opening into its neighbour and merge without pressing Bitir.
5. The hide button looks like a button.
6. Set a room to Diğer: the card shows Diğer and Düzenle preselects it.
7. The door-link line says "(taramadan)" with the note.
8. A room with a dropped door shows the badge or the neighbour hint; "Buraya kapı ekle" places it with the neighbour's
   width.
9. Add a door over a wardrobe: warning, save still allowed.
10. The EN UI shows every new text in English.

## 13. Decisions and open points
Decided by the orchestrator (2026-11-01):
- **Q1** no migration; a durable `RoomType.STORAGE` becomes a later ClickUp task (§6.2 limits apply until then).
- **Q2** the merge applies the draft (§5.2).
- **Q3** neighbour-hint thresholds as proposed (`DOOR_MATCH`, ±0.35 m band).
- **Q4** the object warning covers added or moved openings only.
- **Q5** no slider.

Still open:
- The Storage/Gym case cannot be replayed (no raw scan). The next home run should note whether the drop badge or the
  neighbour hint appears for a door seen only from one side.
