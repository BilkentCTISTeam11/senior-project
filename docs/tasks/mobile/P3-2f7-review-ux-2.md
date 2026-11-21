# P3-2f7 — Opening review UX, second phone test

Status: spec **rev 2**, 2026-11-01. Rev 1 architect review: APPROVE WITH CHANGES (F1–F17 plus 5 code-claim fixes),
applied here; Q1–Q5 defaults accepted (§12). Follow-up to [P3-2f6-review-ux.md](P3-2f6-review-ux.md)
(2f6a–2f6g committed, latest `5f6018be`). Branch: `feature/p3-0-home-model`. Source: the owner's second phone test of
the home review's "Açıklıklar" sheet (`capture/HomeRoomOpenings.tsx`) and the shared opening editor
(`capture/OpeningList.tsx`, used by the single-room review through `capture/OpeningCorrections.tsx`). His phone runs
the EN UI, so every string is given in TR and EN. All paths below are under `apps/mobile/src/` unless stated.

Owner feedback, in short: the editor closes only with buttons; height and sill have no ±5 cm; the sill, swing and split
texts are unclear; typing metres is hard, he wants to mark the span on a bigger plan; "N openings couldn't be imported"
confuses him because the room looks right; fixed glazing above the floor kept a sill of 0 after adding. Plus four open
questions, answered in §10 (nothing implemented for them).

**Rev 2 changelog** (architect review of rev 1)
- F1: tap 1 of mark mode also prefers the draft's wall; it moves to another wall only outside that wall's tolerance (§7.1).
- F2: camera focus is a token `{ wall, nonce }`, applied in an effect on `[focusRequest, width]` after layout; the pan
  offset is rescaled on resize (§6.1).
- F3, F15: the window sill default goes through `programmatic()`; it applies to manual/added openings with sill 0 on a
  switch into a window kind (also after reopening); scanned ones keep their sill (§4.2).
- F4: one shared gesture/animation mock in `src/test-utils/`, used by five suites (§3.5).
- F5: handle 20 pt with 44 pt hit slop; Expand / Mark / Stop in one row; the prompt replaces the zoom help; reset as a
  canvas overlay; expanded height formula (§3.2, §6.2, §7.1).
- F6: mark mode auto-starts only once the screen-reader state is known false, and not for the neighbour-door add or after
  a plan tap gave `along` (§7.1).
- F7: strokes and radii in zoomable mode are divided by the committed zoom (§6.1).
- F8: every touch point of the drop details spelled out (§8.2).
- F9: the drop-details phone step needs a fresh home scan (§11).
- F10: snap targets include the draft's own edges; snap distance `max(5 cm, 8 pt)`; validation after snapping (§7.1).
- F11: reset visibility through `useAnimatedReaction` + `scheduleOnRN` (§6.1).
- F12: `activeOffsetY([-Infinity, 8])`, spring-back in `onFinalize` (§3.2).
- F13: dirty is judged against the snapshot taken when the editor opened (§3.2).
- F14: the drop details render outside the card's grouped summary (§8.2).
- F16: height "−" above the ceiling jumps to ceiling − sill; folding 0.30 m is a stepper rule only; tap 2 on no wall
  gives "Duvara dokun"; focusing a field ends mark mode (§4.1, §7.1).
- F17: more phone steps; Android is not phone-tested (§11).
- Code-claim fixes: §7.1 the draft moves only at tap 2 (tap 1 is the tick and the prompt); §7.1 `onWall` is passed to the
  preview only while marking; §3.5 mocks are needed in all five suites (`captureFlow` and `homeCaptureScreens` have none
  today); §4.1 folding wording (the folding position follows the type, not the sill); §4.1 offset key note (the offset
  field's key contains `draft.width`, so it remounts on every width change).
- Also fixed: P3-2f6 §1 now cites z8tj1htfka for drag handles (was z8tj1htfkb, the catalogue products task).

## 1. Goal, non-goals
**Goal:** the opening editor closes with a swipe like other sheets (asking before it drops changes); every length has
steppers; the texts say plainly what a field means; a span can be set by two taps on an enlarged, zoomable plan; the
drop badge says what was dropped and why, and a merge is never reported as a loss.

**Non-goals:**
- drag handles on the plan (ClickUp z8tj1htfka, as in 2f6; 2f6 §1 corrected in rev 2 from z8tj1htfkb, which is the
  catalogue "door, window and glazing products per opening type" task);
- window opening and sliding directions (§10.1); interior partial walls (§10.2); wall thickness (§10.3);
- swipe-to-close of the full-screen home sheet itself (`HomeRoomOpenings.tsx:241`, `presentationStyle="fullScreen"`);
  it has a back button and an unsaved-changes confirm already (`:135-143`);
- door links for added doors (2f6e, unchanged).

## 2. Verified code state (2026-11-01, `5f6018be`)
| What | Where | Finding |
|---|---|---|
| Editor modal | `capture/OpeningList.tsx:426-430` | `Modal visible transparent animationType="slide" onRequestClose={onClose}` → `KeyboardAvoidingView` → sheet `View` (`maxHeight: '90%'`, `accessibilityViewIsModal`). No handle, no gesture; Android back closes without asking |
| Editor close paths | `OpeningList.tsx:572-579` | "Bitir" (`capture.native.done`) applies; "Vazgeç" (`common.cancel`) calls `onClose` at once, no confirm |
| Preview header | `OpeningList.tsx:203-215, 419, 431-441` | fixed header **outside** the `ScrollView` (`:442`); 210 pt high, 130 pt while the keyboard is shown (`useKeyboardShown`), width `height × 600/480` |
| Wall picker | `OpeningList.tsx:166-191`; `HomeRoomOpenings.tsx:254-255`; `app/rooms/capture-review.tsx:136-137` | **not a modal**: an inline `Card` under the plan with "Vazgeç". There is nothing to swipe. The modal pickers in the editor are the `Choice` dialogs (see next row) |
| Choice dialogs | `rooms/OpeningEditors.tsx:32-53` | centred `Modal` (`animationType="fade"`, scrim `#0008`) for Tür, Yerleşim, "Genişlerken sabit kalan", Kapı açılış yönü, Kapının tarafı; closes by an option, "Vazgeç" or `onRequestClose`; the scrim is not tappable |
| Gesture libraries | `package.json:43-44, 50`; `app/_layout.tsx:5, 34` | `react-native-gesture-handler ~2.32.0`, `react-native-reanimated 4.5.1`, `react-native-worklets 0.10.1` (exports `scheduleOnRN`); one `GestureHandlerRootView` at the app root, **none inside any Modal** |
| Native swipe option | `node_modules/react-native/Libraries/Modal/Modal.d.ts:93-97` | RN 0.86 has iOS `allowSwipeDismissal` for page/form sheets. It cannot ask before closing (it can only be off), and it needs a non-transparent page sheet, so it is not used (§3.1) |
| Plan gestures | `rooms/FloorPlanCanvas.tsx:77-88, 112, 201` | Tap (wall hit, `maxDistance(8)`, multi-touch guard); Pinch and 2-finger Pan exist but are `.enabled(freeform)`; the reset button only for `freeform`. The tap already maps through zoom and pan (`:79`) and divides the hit tolerance by zoom (`:83`) |
| Pinch limits | `rooms/canvasTransform.ts:51-54, 63-76` | `pinchScale` clamps 0.5–4; `canvasMatrix` zooms about the viewport centre, then pans in screen points |
| Wall start | `FloorPlanCanvas.tsx:99-102, 189-196` | copper dot on the start vertex plus an arrow along `wall.dir`; **no text label** |
| Wall hit | `rooms/configurator.ts:135-145` | `wallHitAtPoint` returns the nearest wall within the tolerance and `along` clamped to `[0, length]`; ties go to the later wall (`distance <= nearest`) |
| Length fields | `rooms/OpeningEditors.tsx:11-27` | `LengthField` with optional `syncKey` (re-shows `value` without remount, keeps focus) |
| Steppers today | `OpeningList.tsx:216-219, 339-361, 484-496, 586-597` | width and offset only; `round1mm`; limit by applying the step; one shared `stepSync` counter passed to both fields; `announce(stepAnnounce)` |
| Height / sill fields | `OpeningList.tsx:491-492, 497-498` | `height-${revision}` and `sill-${kind}-${revision}`, `onChange` → `patch` (`:298`); **no `syncKey`, no steppers** |
| Sill visibility | `OpeningList.tsx:497` | shown when `draft.type === 'WINDOW'`: Pencere, Sabit cam, Katlanır cam on a parapet. Hidden for Kapı, Sürme kapı, Katlanır cam at floor level (type DOOR) and Kapısız geçiş (OPENING), whose sill is 0 by rule (`capture/openingEdits.ts:20-22`; `configurator.ts:88`) |
| Fixed glazing type | `packages/scene-schema/src/index.ts:59`; `openingEdits.ts:64-67` | `FIXED_GLAZING: ['WINDOW']`; `kindType('FIXED_GLAZING')` → `WINDOW`. Confirmed: a sill above 0 is allowed |
| Sill 0 window valid | `configurator.ts:85-88`; `scene-schema/src/index.ts:138` | `RANGE` allows sill 0–3 for every type except OPENING (must be 0); schema `nonnegative()` |
| Why sill 0 stayed | `openingEdits.ts:144-147, 187-207, 49-61`; `OpeningList.tsx:311-318` | an added opening starts as a DOOR with sill 0. Switching to Sabit cam goes through `editedOpening({ type: 'WINDOW' })`, which keeps the sill. The window default (sill 0.90) is only applied while `isAdd && untouched`; after any measure edit or step, `setDraft(opening)` keeps sill 0. A scanned door retyped as Sabit cam also keeps 0 |
| Swing | `OpeningList.tsx:499-502`; `openingEdits.ts:79-81`; `FloorPlanCanvas.tsx:153-166` | a choice only for a plain DOOR; options "İçe, sol menteşe"… (`tr.json:746-752`); the plan draws the hinge at the wall-start edge for `*_LEFT` and the arc into the room for `INWARD_*` |
| Split | `OpeningList.tsx:503-517`; `openingEdits.ts:88-115` | offered for WINDOW and OPENING only (not in the add flow); the remainder keeps the original kind (window stays window, passage stays passage), the other part is a DOOR. It never makes a "wall part" |
| Import drops | `capture/normalizeCapture.ts:304-308, 344-353, 452-458, 510-513` | counted as `openingsDropped`: width or height outside 0.3–6 m; no wall match (`!match`); wider than / off the matched wall; the overlap sweep's `dropped`; the top-20 cut. Only a count is kept, no type, width or reason |
| Overlap sweep | `capture/openingOverlaps.ts:58-67, 69-79, 84` | **same type**: merged into the winner, the loser goes to `removed` + `affected` → `merged` → `OPENINGS_MERGED` (not a drop). **Different type**: the loser keeps its longer part outside the winner; if both parts are < 0.30 m it is pushed to `dropped` → `OPENINGS_DROPPED` (`normalizeCapture.ts:454`) |
| Drop in the home review | `capture/homeUploader.ts:61-65, 638-640`; `capture/homeReview.ts:245, 262`; `app/rooms/home-review.tsx:422-423, 439, 448-457` | `LedgerRoom.openingsDropped` (count) → badge `openingsDropped` and its hint, rendered inside the room card's single `accessible` summary `View` (`:439`) |
| Drop texts | `tr.json:1000-1001, 1008`; `en.json:1003-1004, 1011`; `tr.json:1238`, `en.json:1241` | "{{count}} açıklık alınamadı" / "{{count}} openings could not be imported"; scan-summary warning `capture.warnings.OPENINGS_DROPPED` (`app/rooms/capture-review.tsx:182`, `app/rooms/[id]/scan-summary.tsx:79`) |
| Warning storage | `capture/summaryStorage.ts:25`; `capture/types.ts:155` | `OPENINGS_DROPPED` params are `{ count }` only |
| Test mocks | `__tests__/openingReview.test.tsx:18-27`; `openingAddMerge.test.tsx:14`; `capturePlan.test.tsx:11` | gesture-handler mocked as a Proxy (`Tap/Pinch/Pan/Simultaneous`, `GestureDetector` = `View`), **no `GestureHandlerRootView`**; reanimated mock has no `useAnimatedStyle` / `withSpring`. `captureFlow.test.tsx` and `homeCaptureScreens.test.tsx` render the editor and sheet with **no** gesture/reanimated mock at all |
| Offset field key | `OpeningList.tsx:493` | `offset-${draft.wallIndex}-${draft.width}-${revision}`: the offset field remounts on every width change (typed or stepped) |
| Folding position | `openingEdits.ts:33-41` | for a draft that already is Katlanır cam, the position follows the **type** (WINDOW = parapet), not the sill; the 0.30 m sill rule only applies when switching into it |
| Scanned vs added | `normalizeCapture.ts:526-528`; `HomeRoomOpenings.tsx:203`; `capture/store.ts:242` | a scanned opening with a RoomPlan confidence carries `captureConfidence` on the opening (both reviews); both add bindings strip it, and a merge drops it (2f6 §2). An opening without it counts as manual (also a v1 scan's openings — accepted limit) |
| Wall thickness | `packages/scene-engine/src/extrude.ts:27`; `scene-schema/src/index.ts:264` | the 3D walls use a fixed `WALL_THICKNESS = 0.1`; `RoomDocument` has only `floorPolygon`, no per-wall thickness |
| Interior walls | `scene-schema/src/index.ts:219, 279`; `docs/tasks/mobile/M8-10-scan-structures.md` | `RoomDocument.structures` with `kind: WALL` (length × thickness 0.05–0.5 m) exists; M8-10 maps scanned interior walls onto it |

## 3. Part P3-2f7c — swipe down to close the editor
### 3.1 Approach
A custom drag handle with a gesture-handler `Pan`, not the native page sheet: `allowSwipeDismissal` (Modal.d.ts:93-97)
cannot ask before closing and would change the transparent bottom sheet into a page sheet.

### 3.2 `OpeningEditor` changes (`OpeningList.tsx:426-583`)
- **Root view in the modal:** wrap the Modal's content in `GestureHandlerRootView style={{ flex: 1 }}` (outside the
  `KeyboardAvoidingView`). Gesture handler requires it for gestures inside a RN `Modal` on Android; on iOS it is harmless
  and also covers the preview's gestures (§6).
- **Handle (F5):** a new strip at the top of the sheet, **above** the preview header (`:431`): about **20 pt** high, a
  centred 36 × 5 pt grabber (`colors.ink[300]`, radius 3), with `hitSlop` so the touch area is ≥ 44 pt (12 pt above and
  below; the sheet's top padding gives the room). `testID="capture-opening-handle"`. Hidden from VoiceOver
  (`accessibilityElementsHidden`, `importantForAccessibility="no-hide-descendants"`): the Cancel button and the escape
  gesture are the accessible paths (§3.4).
- **Pan only on the handle** (`GestureDetector` around the strip). The pan never covers the `ScrollView` (`:442`) or the
  preview, so it does not fight scrolling, the preview's taps or its pinch; no `simultaneousWithExternalGesture` wiring
  is needed. `Gesture.Pan().activeOffsetY([-Infinity, 8]).failOffsetX([-24, 24])` (F12: only a downward drag activates;
  an upward one never does).
- **Animation:** the sheet `View` becomes an `Animated.View` with `translateY` (shared value); `onUpdate`:
  `translateY = max(0, translationY)` (no upward drag).
- **Release:** pure `sheetDragOutcome({ translationY, velocityY, sheetHeight })` in `capture/openingReview.ts`:
  `'close'` when `translationY > min(140, 0.3 × sheetHeight)` or (`velocityY > 900` and `translationY > 30`), else
  `'back'`. `onEnd` with `'close'` calls `scheduleOnRN(requestClose)` (react-native-worklets). **`onFinalize`** (F12)
  springs `translateY` back to 0 unless a close was started (a cancelled or failed gesture, e.g. a system interruption,
  never leaves the sheet half down); `withSpring`, or 0 at once with `useReducedMotion()`.
- **Close request** (`requestClose`, one function):
  1. `Keyboard.dismiss()`;
  2. not dirty → `onClose()`; the Modal's own slide animation finishes from where the sheet is. If the phone test shows a
     jump, animate `translateY` to the sheet height (≤ 180 ms) first, then close;
  3. dirty → `translateY` back to 0, then `Alert.alert` (the same native confirm the sheet uses,
     `HomeRoomOpenings.tsx:139-142`): "Düzenlemeye devam et" (`style: 'cancel'`) and "Değişiklikleri sil"
     (`style: 'destructive'` → `onClose()`).
- `requestClose` is also used for the Modal's `onRequestClose` (Android back, today `onClose`, `:426`) and for
  `onAccessibilityEscape` on the sheet view (§3.4).
- **"Vazgeç" stays immediate** (`:579`): it is an explicit choice. "Bitir" is unchanged.
- **Dirty (F13):** pure `openingEditorDirty(draft, initial, splitMode)`: `splitMode`, or any of `wallIndex`, `type`,
  `kind`, `width`, `offset`, `height`, `sillHeight ?? 0`, `swing ?? 'NONE'` differs (`Object.is`) from `initial`.
  `initial` is a **snapshot taken once when the editor opens**: `useState(() => initialDraft(original))` next to
  `openedWith` (`:251`), never recomputed from props, so a parent re-render (a new `openings` array, a status update)
  cannot make a changed draft look clean or a clean one dirty. In the add flow the snapshot is `initialDraft(adding)`,
  so an add closed before any change only drops the picked wall and does not ask. A read-only editor (`disabled`) is
  never dirty.
- **Keyboard:** the `KeyboardAvoidingView` (`:427`) stays outside the animated sheet, so its padding and the drag
  translate add up; the keyboard is dismissed only when a close is requested, not when the drag starts (that would move
  the sheet under the finger).

### 3.3 Choice dialogs (`OpeningEditors.tsx:37-50`)
No swipe (they are centred dialogs), but a tap on the scrim closes them, like "Vazgeç": a `Pressable` fills the scrim
behind the `Card` (`accessible={false}`, the Card stays `accessibilityViewIsModal`). Nothing is lost there, so no confirm.

### 3.4 Strings and accessibility
- `capture.openings.discardTitle`: "Bu açıklıktaki değişiklikler uygulanmadı." / "Your changes to this opening are not
  applied."
- `capture.openings.discardMessage`: "Kapatırsan bu değişiklikler silinir." / "If you close, these changes are lost."
- `capture.openings.keepEditing`: "Düzenlemeye devam et" / "Keep editing"
- `capture.openings.discardChanges`: "Değişiklikleri sil" / "Discard changes"
- VoiceOver: the two-finger escape (`onAccessibilityEscape`) runs `requestClose`; the native alert keeps focus and reads
  the title. The handle is decorative.

### 3.5 Tests
- `sheetDragOutcome`: 150 pt slow → close; 100 pt slow on a 600 pt sheet → back; 40 pt at 1000 pt/s → close; 20 pt at
  1000 pt/s → back; negative translation → back.
- `openingEditorDirty`: unchanged → false; width typed → true; NaN width → true; split on → true; add flow unchanged
  → false.
- `openingReview.test.tsx`: Modal `onRequestClose` and the sheet's `onAccessibilityEscape` (via `UNSAFE_getByProps` /
  `fireEvent(…, 'accessibilityEscape')`): clean → `onClose`, no alert; after typing a width → `Alert.alert` with the
  title; pressing "Değişiklikleri sil" → `onClose`; "Düzenlemeye devam et" → still open, draft kept. "Vazgeç" still
  closes at once.
- Choice: a press on the scrim closes the dialog without `onSelect`.
- `openingEditorDirty` against the snapshot: re-rendering the editor with a new `openings` array (same values) after a
  width edit keeps it dirty; without an edit keeps it clean.
- **Shared mock (F4):** one module `src/test-utils/gestureMocks.ts` exporting factories for
  - `react-native-gesture-handler`: pass-through `GestureHandlerRootView`; `GestureDetector` = `View`; `Gesture.Tap /
    Pinch / Pan / Simultaneous` returning a chainable Proxy (every builder method, e.g. `activeOffsetY`, `onFinalize`,
    returns the gesture) that records `enabled(...)` for assertions;
  - `react-native-reanimated`: `default.createAnimatedComponent`, `default.View` / `Animated.View` = `View`,
    `useSharedValue`, `useAnimatedProps`, `useAnimatedStyle` (calls the worklet), `withSpring` / `withTiming` (return the
    target), `useReducedMotion` (false), `useAnimatedReaction` (runs the reaction once with the current value);
  - `react-native-worklets`: `scheduleOnRN(fn, ...args)` calls `fn(...args)` at once.

  The mock is needed in **all five suites** that render the editor or a plan: `openingReview`, `openingAddMerge`,
  `capturePlan` (each has its own partial mock today, `openingReview.test.tsx:18-27`, `openingAddMerge.test.tsx:14`,
  `capturePlan.test.tsx:11`, replaced by the shared one) and `captureFlow`, `homeCaptureScreens` (no mock today; the new
  `GestureHandlerRootView` inside the Modal and the animated sheet need it). Each suite uses
  `jest.mock('react-native-gesture-handler', () => require('../test-utils/gestureMocks').gestureHandlerMock())` (and the
  same for reanimated and worklets); `testPathIgnorePatterns` does not cover `src/test-utils/` and needs no change since
  it holds no tests.

## 4. Part P3-2f7b — steppers on height and sill (and the sill default)
### 4.1 Steppers
- `StepRow` (`OpeningList.tsx:586-597`) takes `field: 'width' | 'offset' | 'height' | 'sill'`; a row under the height
  field (`:491-492`) and, when shown, under the sill field (`:497-498`). Test ids
  `capture-opening-{height|sill}-{minus|plus}`, ≥ 44 pt (`size="sm"`, `ui/Button.tsx:25`).
- **Rules as for width and offset** (`:339-361`): `round1mm`; a button is disabled when applying its step does not move
  the value in its direction, or a needed value is non-finite; the value goes through the same call as typing
  (`patch({ height })` / `patch({ sillHeight })`, `:298`), so `untouched` becomes false.
  - `heightStep(sign)`: needs finite `height`, `sill = sillHeight ?? 0` and `ceilingHeight`;
    `max = max(0.3, min(6, round1mm(ceilingHeight − sill)))`; `next = clamp(round1mm(height + sign·0.05), 0.3, max)`.
    **Above the ceiling (F16):** when `height > max` (a scanned or typed height that reaches past the ceiling, the
    non-blocking `HEIGHT` warning, `configurator.ts:93`), "−" jumps straight to `max` (= ceiling − sill) instead of
    5 cm down, and "+" is disabled.
  - `sillStep(sign)`: only for type WINDOW; `min = 0.30` for Katlanır cam on a parapet, else 0;
    `max = max(min, min(3, round1mm(ceilingHeight − height)))`. The 0.30 m floor is **a stepper rule only** (F16): it
    mirrors `PARAPET_MIN_SILL` (`openingEdits.ts:14`), which decides the position only when switching *into* folding
    glazing (`:33-35`). For a draft that already is Katlanır cam the position follows the type (WINDOW = parapet,
    `:37-41`), not the sill, so typing a lower sill keeps it on a parapet and stays valid (`RANGE` allows 0–3 m); the
    stepper just does not go below 0.30.
- **Per-field sync without remount:** today one `stepSync` counter (`:259`) is passed to the width and offset fields
  (`:484, 494`). Replace it by `stepSync: Record<'width' | 'offset' | 'height' | 'sill', number>` and pass
  `syncKey={stepSync.height}` / `{stepSync.sill}` to the height and sill fields (they have none today). Offset, height
  and sill steps bump only their own key; a width step bumps `width`. So a half-typed "1," in the height field is not
  overwritten by a width step.
  - **Offset key note (corrected):** the offset field's key is `offset-${draft.wallIndex}-${draft.width}-${revision}`
    (`:493`), so it **remounts on every width change**, typed or stepped, and shows the anchored offset that way; its
    `syncKey` only matters for offset steps. This stays as it is (the remount happens on the offset field, not on the
    focused width field). The keys `height-${revision}` and `sill-${kind}-${revision}` stay too: steps do not bump
    `revision`, programmatic changes (§4.2, §7) still remount.
- **Announced:** `capture.openings.stepAnnounce` with new labels `stepHeight` "Yükseklik" / "Height" and `stepSill`
  "Parapet yüksekliği" / "Sill height".
- **Labels:** `heightMinus` "Yüksekliği 5 cm azalt" / "Decrease the height by 5 cm"; `heightPlus` "Yüksekliği 5 cm
  artır" / "Increase the height by 5 cm"; `sillMinus` "Parapet yüksekliğini 5 cm azalt" / "Decrease the sill height by
  5 cm"; `sillPlus` "Parapet yüksekliğini 5 cm artır" / "Increase the sill height by 5 cm".

### 4.2 Sill of an added window (item 6)
No visibility bug: the sill field is shown for every WINDOW-type kind and hidden only where the sill is 0 by rule
(§2). The issue is the default: the 0.90 m window sill is only applied while `isAdd && untouched`
(`OpeningList.tsx:311-316`).

**Rule (F15, decided):** a **manual or added** opening that is switched into a window kind (Pencere, Sabit cam;
Katlanır cam on a parapet already gets 0.90 through `openingWithKind`, `openingEdits.ts:56-59`) **while its sill is 0**
gets the window default sill `defaultOpeningSize('WINDOW', …).sillHeight` (0.90 m, `openingEdits.ts:146`), also after
measures were edited and also when the opening is reopened later (an added door saved and edited again). "Manual or
added" = the editor's add flow, or an opening without `captureConfidence` (§2 row "Scanned vs added"). Width and offset
are kept; the height is clamped so `sill + height ≤ ceilingHeight` (keeping at least 0.3 m). A **scanned** opening keeps
its sill on a retype (a scanned "door" retyped as Sabit cam is usually floor-level glazing): the field is shown and 0
stays valid (Q3). The untouched add path is unchanged.

**Implementation (F3):** in `setKind` (`:299-319`), after `openingWithKind`, when the rule applies the result goes
through **`programmatic()`** (`:297`: `rebase` + `revision` bump), not `setDraft`, so the length fields remount and show
the new sill and the clamped height (the sill field's key `sill-${kind}-${revision}` remounts anyway on the kind change;
the height field needs the revision). `untouched` is not reset.

The preview summary gains the sill for WINDOW types: `capture.openings.previewSummarySill` "Duvar {{wall}} · başından
{{offset}} m · genişlik {{width}} m · parapet {{sill}} m" / "Wall {{wall}} · {{offset}} m from the start · {{width}} m
wide · sill {{sill}} m".

### 4.3 Tests (`openingReview.test.tsx`, `openingAddMerge.test.tsx`)
- height 2.10 + 5 cm → 2.15 (rounded), one announcement; on a 2.50 m ceiling with sill 0.4 the "+" is disabled at 2.10;
- height 2.70 on a 2.60 m ceiling (sill 0): "+" disabled, "−" → 2.60 in one press, announced as 2,60;
- sill on Sabit cam at 0 → "−" disabled, "+" → 0.05; Katlanır cam on a parapet at 0.30 → "−" disabled; typing 0,10
  there keeps the parapet position and no blocking issue;
- no sill field and no sill steppers for Kapı, Sürme kapı, Katlanır cam at floor level and Kapısız geçiş;
- typing "1," in height, then width "+5 cm": the height text is still "1,"; the height field keeps focus after its own
  step (same element, no remount);
- **F3:** add flow Kapı → width typed 1,40 → Sabit cam: sill 0.90, width 1.40 kept, and the **rendered** sill and
  height fields show "0,90" and the clamped height (remount through `revision`); untouched → 0.90 (existing);
- **F15:** an added door already in the list (no `captureConfidence`), reopened → Pencere: sill 0.90; the same with
  sill 0.40 set before → kept; a scanned DOOR (with `captureConfidence`) → Sabit cam keeps sill 0, sill field shown, no
  blocking issue; a WINDOW with sill 0 validates without `RANGE`.

## 5. Part P3-2f7a — plain texts
Capture-specific keys where the shared `configurator.*` keys are also used by the configurator screen
(`OpeningEditors.tsx:62-67`), so that screen keeps its texts.

| Field | Today TR / EN | New TR / EN |
|---|---|---|
| Sill label (`OpeningList.tsx:497`, `configurator.sill`, `tr.json:730`, `en.json:733`) | "Pencere eşiği (m)" / "Window sill (m)" | new `capture.openings.sillLabel` "Parapet yüksekliği (m)" / "Sill height (m)" |
| Sill help (new, under the field) | — | `capture.openings.sillHelp` "Parapet yüksekliği: yerden pencerenin alt kenarına. 0 ise cam yere kadar iner." / "Sill height: from the floor to the bottom edge of the window. 0 means the glass goes down to the floor." |
| Swing label (`:499`, `configurator.swing`, `tr.json:731`, `en.json:734`) | "Kapı açılış yönü" / "Door swing" | new `capture.openings.swingLabel` "Menteşe tarafı ve açılış yönü" / "Hinge side and opening direction" |
| Swing help (new) | — | `capture.openings.swingHelp` "Menteşelerin hangi tarafta olduğunu ve kapının odaya mı dışarı mı açıldığını seç. Plandaki yay sonucu gösterir." / "Choose which side the hinges are on and whether the door opens into the room or out of it. The arc on the plan shows the result." |
| Split button (`:508`, `tr.json:1139`, `en.json:1142`) | "Kapı + kalan bölüm olarak böl" / "Split into door + rest" | "Kapı ve yanındaki bölüm olarak ayır" / "Split into a door and the part beside it" |
| Split help (new, under the button) | — | `capture.openings.splitHelp` "Tek açıklığı ikiye ayırır: bir kapı ve kalan cam ya da geçiş bölümü. Örnek: sabit camın yanındaki cam kapı." / "Splits one opening into a door and the remaining glass or passage part. For example, a glass door next to fixed glazing." (Not "wall part": the remainder keeps the original kind, `openingEdits.ts:102-105`.) |
| Anchor (`:487`, `tr.json:1149`, `en.json:1152`) | "Genişlerken sabit kalan" / "Keep fixed when resizing" | "Genişlik değişince yerinde kalan kenar" / "Edge that stays put when the width changes" |
| Anchor centre (`tr.json:1152`) | "Orta" / "Centre" | "Orta (iki yana eşit)" / "Centre (equally on both sides)" |
| Folding position (`:452`, `tr.json:1117`, `en.json:1120`) | "Yerleşim" / "Position" | "Cam nereden başlıyor" / "Where the glass starts" |
| Frame help (`tr.json:1122`, `en.json:1125`) | "RoomPlan kapı ve pencereleri…" / "RoomPlan measures…" | "RoomPlan" → "Tarama" / "The scan" (rest unchanged) |
| Check help (`tr.json:1105`, `en.json:1108`) | "RoomPlan bu açıklıkların türünü ayırt edemiyor…" / "RoomPlan can't tell…" | "Tarama bu açıklıkların türünü ayırt edemedi. Her birine dokunup türünü seç." / "The scan couldn't tell what type these openings are. Tap each one and choose its type." |
| `reasons.RANGE` (`tr.json:1179`, `en.json:1182`) | "…pencere eşiği 0–3 m, başlangıç uzaklığı en az 0 olmalı. Açıklıkta eşik olmaz." / "…sill 0–3 m, and offset at least 0. An opening has no sill." | "Genişlik ve yükseklik 0,3–6 m, parapet yüksekliği 0–3 m, duvarın başından uzaklık en az 0 olmalı. Kapısız geçişte parapet olmaz." / "Width and height must be 0.3–6 m, sill height 0–3 m, and the distance from the wall start at least 0. An open passage has no sill." |
| `reasons.HEIGHT` (`tr.json:1184`, `en.json:1187`) | "…Yüksekliğini ve eşiğini kontrol et." / "…Check its height and sill." | "…Yüksekliğini ve parapet yüksekliğini kontrol et." / "…Check its height and sill height." |

Kept as they are (checked, plain enough): width / height labels (`tr.json:727-728`), offset label and help
(`tr.json:1124-1125`), kinds (`:1109-1116`), "İçeriden bakınca kapının tarafı" (`:1142`), swing options
(`:746-752`), `kindHelp`, `passageHelp`, `wholeWall`. The `reasons.*` keys are shared with the single-room review, which
is intended.

Tests: `i18n.test.ts` key parity; the sill, swing and split help lines render under their controls; the configurator
screen still shows "Pencere eşiği (m)" and "Kapı açılış yönü".

## 6. Part P3-2f7e — bigger, zoomable preview and a labelled wall start
### 6.1 `FloorPlanCanvas` (opt-in, other callers unchanged)
- **`zoomable?: boolean`:** enables the existing Pinch and 2-finger Pan (`:87-88`, today `.enabled(freeform)`) without
  the freeform scale/origin (`:65-74`). One-finger input stays the tap, so a pan never steals a mark tap (§7).
- **Reset as an overlay (F5, F11):** in zoomable mode the reset control is a small round button (44 pt, icon plus
  `accessibilityLabel={t('configurator.resetView')}`) **inside the canvas, top-right corner**, absolutely positioned over
  the SVG, not the full-width ghost button under it (`:201`, kept for `freeform`). Visibility is React state driven from
  the UI thread: `useAnimatedReaction(() => zoom.value !== 1 || tx.value !== 0 || ty.value !== 0, (changed, previous) =>
  { if (changed !== previous) scheduleOnRN(setCameraChanged, changed); })`. Reset sets zoom 1 and offset 0.
- **Committed zoom (F7):** the same reaction family keeps `committedZoom` (React state), updated in the pinch's `onEnd`
  and after a focus or reset (not on every pinch frame). In zoomable mode every screen-sized drawing — wall strokes
  (`:142`), opening strokes (`:161-165`), corner and badge radii (`:178-186`), the start dot and arrow (`:100, 110,
  189-196`), the dimension line (`:169-176`), the mark tick and the start label (below) — is divided by `committedZoom`,
  so a 4× zoom does not draw 4× thick lines. The wall labels already compensate (`wallLabelLayout`, `:24-28`). Without
  `zoomable` `committedZoom` is 1 and nothing changes.
- **Focus a wall (F2):** prop `focusWall?: { wall: number; nonce: number }`, a token, so pressing "Mark" twice on the
  same wall refocuses. Pure `wallFocusCamera(wall, projection, viewport)` in `rooms/canvasTransform.ts`: zoom
  `clamp(min(0.8·W / |Δx|, 0.8·H / |Δy|), 1, 4)` from the wall's projected extent (SVG units, plus 0.6 m margin), offset so
  the wall midpoint maps to the viewport centre under `canvasMatrix` (`:63-68`): `offset = zoom·(centre − p)·width / W`.
  - applied in a `useEffect` on `[focusWall?.nonce, width]`, i.e. **after layout** (`width` comes from `onLayout`,
    `:113`; the initial 360 is a placeholder, so an effect that ran before layout runs again with the real width);
  - `withTiming` (instant with reduced motion);
  - **resize:** the pan offset is in screen points (`canvasTransform.ts:56-60, 66-67`), so when `width` changes (expand
    toggle, keyboard shrink) `tx/ty` are rescaled by `newWidth / oldWidth` in the same effect that stores the width (a
    `useRef` keeps the previous width). The view therefore keeps showing the same part of the plan.
- **Wall-start label:** with `wallNumbers` and `wallStart`, a text `capture.openings.wallStartLabel` "Başlangıç" /
  "Start" next to the start dot (`:189-196`), placed 16 pt from the start vertex along `inwardNormal` and 10 pt back
  along `−dir` (outside the arrow), 11 pt, copper 600 with a white halo stroke; `testID="plan-wall-start-label"`.
  Skipped when it would cover that wall's number badge (distance < badge radius + 12 pt).
- **`preferWall?: number`** (for §7): in the tap handler (`:77-86`), when the tap is within the hit tolerance of this
  wall, it wins over a nearer neighbour (corner taps). Otherwise `wallHitAtPoint` as today.
- **`markAlong?: { wallIndex: number; along: number }`** (for §7): a copper tick across the wall at that point
  (`testID="plan-mark-start"`), scaled by `committedZoom` like the other marks.
- **`onMiss?: () => void`** (for §7, F16): called when a tap ends on no wall (today such a tap does nothing, `:83-84`).

### 6.2 Editor preview (`OpeningList.tsx:431-441`)
- **One control row (F5)** under the preview, `flexDirection: 'row'`, `flexWrap: 'wrap'`, `size="sm"` buttons:
  **Expand** "Planı büyüt" / "Enlarge plan" ↔ "Planı küçült" / "Make the plan smaller"
  (`testID="capture-opening-preview-expand"`, `accessibilityState={{ expanded }}`), **Mark** and, while marking,
  **Stop** (§7.1) take the same row.
- **Expanded height (F5):** `min(0.55 × windowHeight, sheetMax − headerRest − 160)`, where `sheetMax = 0.9 ×
  windowHeight` (the sheet's `maxHeight`, `:429`), `headerRest` = handle + summary line + control row + the line under
  them (measured with `onLayout`), and 160 pt keeps the title and the first field visible below. The width follows
  `height × 600/480`, capped at the sheet's inner width. `useWindowDimensions()` gives the window height. The keyboard
  still forces the 130 pt size (`PREVIEW_HEIGHT.keyboard`, `:204`); expanding dismisses the keyboard.
- The preview canvas gets `zoomable`. One line under the control row: `capture.openings.zoomHelp`
  "İki parmakla yakınlaştırıp kaydırabilirsin." / "Pinch to zoom, drag with two fingers to move." while expanded and not
  marking; **while marking the mark prompt replaces it** (same place, so the header height does not jump).
- `planHelp` (`tr.json:1138`, `en.json:1141`) becomes "Plandaki numaralar duvar numaraları. Seçili duvar kalın çizilir;
  ● Başlangıç ve ok, duvarın nereden başladığını ve hangi yöne gittiğini gösterir." / "The numbers on the plan are the
  wall numbers. The selected wall is drawn thicker; ● Start and the arrow show where the wall starts and which way it
  runs."

### 6.3 Tests (`capturePlan.test.tsx`, `canvasTransform.test.ts`)
- `wallFocusCamera`: after the camera, the wall midpoint maps to the viewport centre (±1e-6) for a rotated,
  non-rectangular polygon; zoom is 1 for a wall that already fills the view and 4 for a 0.4 m wall in a 6 m room;
- `zoomable` enables pinch/pan (mock records `.enabled(true)`), absent → as today; the reset overlay appears after a
  (mocked) camera change through `useAnimatedReaction`, and the freeform reset button is unchanged;
- strokes and radii with `zoomable` and `committedZoom` 2 are half of those at 1; without `zoomable` unchanged (snapshot);
- focus: a token with a new nonce on the same wall refocuses; the effect re-runs when `onLayout` reports the real width;
  a width change from 300 to 360 scales `tx/ty` by 1.2;
- expanded height formula with mocked `useWindowDimensions` (667 pt and 932 pt windows);
- `plan-wall-start-label` with `wallNumbers` + `wallStart`, text "Başlangıç"/"Start"; absent without `wallNumbers`;
- `preferWall`: a tap at a shared corner returns the preferred wall;
- expand toggle changes the preview size and its `expanded` state; with the keyboard shown the size stays 130 pt.

## 7. Part P3-2f7f — mark the span on the plan
### 7.1 Flow
- A button **"Planda işaretle" / "Mark on the plan"** (`testID="capture-opening-mark"`) in the preview's control row
  (§6.2), for the edit and add flows, all kinds; not in split mode or read-only.
- Pressing it expands the preview (§6.2), dismisses the keyboard, requests a focus on the draft's wall
  (`focusWall = { wall: draft.wallIndex, nonce: n + 1 }`), and sets `mark = { step: 'start' }`. Prompt line (polite live
  region, `testID="capture-opening-mark-prompt"`, in place of the zoom help): `markStart` "Açıklığın başladığı noktaya
  dokun." / "Tap where the opening starts."
- **`onWall` only while marking (corrected):** the preview gets `onWall` (`FloorPlanCanvas.tsx:43, 77`) only while
  `mark !== null`; otherwise it gets none, so the tap gesture stays disabled (`:77`, `.enabled(!!onPoint || !!onWall)`)
  and a stray tap on the preview does nothing. `preferWall = draft.wallIndex` and `onMiss` are passed together with it.
- **Tap 1 (start), F1:** `preferWall = draft.wallIndex` here too, so a tap near a corner stays on the current wall. Only
  a tap **outside that wall's tolerance** that hits another wall moves the opening there (`setWall(index)`,
  `:320-327`, then a new focus token). Store `along1 = snap(along)` in `mark` and draw it as the `markAlong` tick; the
  prompt becomes `markEnd` "Şimdi bittiği noktaya dokun." / "Now tap where it ends." **The draft, the fields and the
  summary do not change at tap 1** (corrected): `along1` is shown only by the tick and the prompt.
- **Tap 2 (end):** `preferWall = draft.wallIndex`.
  - a hit on another wall → error `markSameWall` "Bitiş noktası da Duvar {{number}} üzerinde olmalı." / "The end point
    must be on Wall {{number}} too."; stay in `end`;
  - no wall at all (`onMiss`, F16; also at tap 1) → `markMiss` "Duvara dokun." / "Tap on a wall."; stay in the step;
  - else pure `markedSpan(along1, along2, wallLength, targets, snapDistance)`:
    - `snap(v) = round(v · 100) / 100` (1 cm), then clamp to `[0, wallLength]` (`along` is already clamped by
      `wallHitAtPoint`, `configurator.ts:140`);
    - **edge snap (F10):** a value within `snapDistance` of a target moves onto it. Targets: both wall ends, the edges of
      the other openings on that wall, and **the draft's own current edges** (so re-marking an extension can reuse the
      edge it keeps). `snapDistance = max(0.05, 8 / (pixelsPerMetre × committedZoom / svgPerPoint))` metres, i.e. 5 cm or
      about 8 screen points, whichever is larger; the canvas reports its current metres-per-point with the tap
      (`onWall(index, along, metresPerPoint)`, an optional third argument);
    - `offset = min(a, b)`, `width = |b − a|`; taps may come end-first;
    - **validation after snapping:** `width < 0.30` → `markTooNarrow` "Açıklık en az 30 cm olmalı. Bitiş noktasına
      yeniden dokun." / "An opening must be at least 30 cm wide. Tap the end point again."; stay in `end`. The snapped
      span then goes through the normal checks (`validateCapturedOpenings` on the candidate, `:270-273`).
  - Valid → `programmatic({ ...draft, offset, width })` (rebases, bumps `revision`, fields show the new numbers),
    `setUntouched(false)`, `setWholeWall(null)`; `mark = null`; announce `markDone` "İşaretlendi: başından {{offset}} m,
    genişlik {{width}} m" / "Marked: {{offset}} m from the start, {{width}} m wide". Overlap or fit issues show as usual
    (`:548-551`); nothing is moved silently.
- **Stop:** "İşaretlemeyi bırak" / "Stop marking" (`testID="capture-opening-mark-cancel"`, same control row) leaves the
  draft as it was.
- **Focusing a field ends mark mode (F16):** `onFocus` of any `LengthField` sets `mark = null` (a new optional
  `onFocus` prop on `LengthField`, `OpeningEditors.tsx:11-27`); the tick goes away, the draft is unchanged.
- **Add flow auto-start (F6):** when the editor opens with `adding`, mark mode starts by itself (expanded, focused,
  `step: 'start'`) so "Açıklık ekle" and "Duvarın bir kısmını geçişe çevir" become: pick the wall, tap start, tap end —
  but only
  - once the screen-reader state is **known** to be false (`useScreenReaderEnabled` returns `undefined` until
    `isScreenReaderEnabled()` resolves; no auto-start while `undefined` or `true`);
  - not for the neighbour-door add ("Buraya kapı ekle", `HomeRoomOpenings.tsx:259-263`), which already has the
    neighbour's width and position;
  - not when the wall was picked by a plan tap that gave `along` (`HomeRoomOpenings.tsx:249-250`,
    `capture-review.tsx:132-133`): the user already pointed at the spot.
  `AddState` gets an optional `source: 'list' | 'plan' | 'neighbour'` set by these three callers; auto-start only for
  `'list'`. The default opening is drawn meanwhile and stays if the user stops marking.
- **Extend:** an existing opening is extended by marking its new full span (start at its far edge — the own-edge snap
  helps — end at the new end). Same two taps, no extra mode.
- Steppers, the whole-wall checkbox and typing still work after marking.

### 7.2 Accessibility
The plan is decorative for VoiceOver (`:432`), so marking cannot work with it. The mark button is rendered only while no
screen reader is running (`AccessibilityInfo.isScreenReaderEnabled` + `screenReaderChanged` listener, a small
`useScreenReaderEnabled` hook in `ui/`, `boolean | undefined` until the first answer); fields and steppers are the
VoiceOver path (Q5). Prompts use
`accessibilityLiveRegion="polite"`, errors `announceError`.

### 7.3 Tests (`openingAddMerge.test.tsx`, `openingReview.test.tsx`, unit)
- `markedSpan`: 1.234 / 2.006 → offset 1.23, width 0.78; reverse order same; 3 cm from the wall end → snaps to the end;
  4 cm from a neighbour's edge → touches it; 4 cm from the draft's own edge → onto it; with `metresPerPoint` 0.01 the
  snap distance is 8 cm; a span that snaps below 0.30 → too narrow;
- edit flow: mark start 0.5, end 1.7 on wall 2 → after tap 1 the fields and summary are **unchanged** and the tick is
  drawn; after tap 2 draft offset 0.5, width 1.2, fields and summary updated, one announcement;
- tap 1 at a shared corner stays on the current wall (`preferWall`); tap 1 clearly on another wall moves the draft;
  tap 2 on another wall → `markSameWall`; a tap on no wall → "Duvara dokun", step kept;
- the preview has no `onWall` outside mark mode (tap gesture disabled);
- focusing the width field while marking ends mark mode, draft unchanged;
- add flow from the list opens in mark mode only after the mocked `isScreenReaderEnabled` resolves `false`; not while
  pending, not with `true`, not for the neighbour-door add, not after a plan tap; "Stop marking" keeps the default
  opening; passage add marked → OPENING with the span;
- mark button absent in split mode, read-only, and with a mocked screen reader.

## 8. Part P3-2f7d — what was not imported
### 8.1 Finding: is a merge counted as a drop?
- **Same-type merge: no.** The absorbed opening goes to `removed` and `affected` only (`openingOverlaps.ts:58-67`),
  so it is counted in `merged` (`:84`) → `OPENINGS_MERGED` (`normalizeCapture.ts:512-513`), never in
  `openingsDropped`.
- **Different-type overlap: yes, wrongly in most cases.** When a narrower opening of another type overlaps the winner
  and both of its outside parts are < 0.30 m, it is pushed to `dropped` (`openingOverlaps.ts:72-74`) and counted in
  `openingsDropped` (`normalizeCapture.ts:454`). Its span is (almost) fully covered by the winner, so the plan looks
  right — the likely source of the owner's badge, next to size drops of RoomPlan slivers under 0.3 m
  (`normalizeCapture.ts:306-308`). It is a real loss only when a walkable opening (DOOR or OPENING) disappears under a
  WINDOW (the door becomes window). A window under a door, or a door under a passage, loses nothing.

### 8.2 Fix
Every touch point (F8):
- **Type** `DroppedOpening = { type: 'DOOR' | 'WINDOW' | 'OPENING'; width: number | null; reason: DropReason }`
  in `capture/types.ts` next to `CaptureWarning` (`:150-159`); `DropReason = 'TOO_SMALL' | 'TOO_LARGE' | 'INVALID_SIZE'
  | 'NO_WALL' | 'OFF_WALL' | 'COVERED' | 'LIMIT'`. `width` is `null` when RoomPlan's value is not finite.
- **`normalizeCapture`** collects `droppedOpenings: DroppedOpening[]` at each existing drop:
  - size check (`:304-308`): `INVALID_SIZE` when width or height is not finite (**its own reason, never "NaN m"**),
    else `TOO_SMALL` (< 0.3) or `TOO_LARGE` (> 6);
  - wall match (`:344-353`): `NO_WALL` for `!match`, `OFF_WALL` for wider than the wall or off its ends;
  - overlap sweep (`:452-454`): today `marksDropped += …manual` (`:453`) and `openingsDropped += …!manual` (`:454`).
    New: **manual drops stay in `MARKS_DROPPED`** unchanged (`:453`, no item); a scanned dropped pair is `COVERED` and
    counted at `:454` **only** when its type is DOOR or OPENING and its winner's type is WINDOW; any other scanned
    `COVERED` drop is not counted in `openingsDropped` (see the next bullet) and gets no item;
  - top-20 cut (`:455-458`): `LIMIT` for the scanned ones; manual ones stay in `MARKS_DROPPED` (`:457`).
- **`resolveOpeningOverlaps`** (`openingOverlaps.ts`):
  - `dropped` becomes `{ pair: P; byType: OpeningType }[]` (`:15, 41, 74`): the winner's type is recorded at the push;
  - the **`merged` computation** (`:84`) changes from `[...affected].filter((pair) => !dropped.includes(pair))` to
    count `affected` minus dropped pairs **plus the harmless covered scanned losers** (not manual, and not
    DOOR/OPENING under a WINDOW). The rule lives in one exported pure helper `isHarmlessCover(loserType, byType)`, used
    by both files so they cannot disagree. The `OPENINGS_MERGED` text ("merged or shortened") then covers them; the
    scan-summary texts (`capture-review.tsx:182`, `scan-summary.tsx:79`) follow automatically.
- **Warning:** `CaptureWarning` `OPENINGS_DROPPED` (`types.ts:155`) becomes `{ count: number; items?: DroppedOpening[] }`,
  `items` capped at 20 (the count stays the full number). **`summaryStorage.ts:25`** gets its own schema for it:
  `z.object({ code: z.literal('OPENINGS_DROPPED'), params: z.object({ count: number, items: z.array(droppedItem).max(20)
  .optional() }) })`, with `droppedItem` a strict object of the enum type, `width: number.nullable()` and the reason
  enum; a stored summary without `items` still parses.
- **Ledger:** `LedgerRoom.openingsDroppedItems?: DroppedOpening[]` next to `openingsDropped`
  (`homeUploader.ts:61-65`), written and deleted together with the count (`:638-640`). **Sanitised on read:**
  `validLedger` (`:234-239`) only checks the ledger's shape, so `buildReviewModel` reads the items through a pure
  `droppedItemsOf(room)` that keeps at most 20 entries whose `type` and `reason` are in the enums and whose `width` is a
  finite number in 0–30 m or `null`, and drops the rest. Old ledgers have only the count; a rebuild loses both (accepted
  in 2f6 F13).
- **Review model** (`homeReview.ts`): `ReviewRoom` (`:32-33`) gets `openingsDroppedItems: DroppedOpening[]`; the badge
  condition (`:245`) and the count (`:262`) are unchanged, and the row also carries `droppedItemsOf(room)`.
- **Card** (`home-review.tsx:448-457`):
  - badge `openingsDropped_one/_other`: "{{count}} parça alınmadı" / "{{count}} scan part not imported", "{{count}} scan
    parts not imported";
  - hint `badgeHints.openingsDropped`: "Bunlar genelde duvar kenarındaki ince parçalardır. Oda doğru görünüyorsa bir
    şey yapman gerekmez; bir kapı ya da pencere eksikse Açıklıklar’dan ekle." / "These are usually thin slivers at a wall
    edge. If the room looks right, there is nothing to do; if a door or window is missing, add it under Openings.";
  - a button "Ayrıntıları göster" / "Show details" ↔ "Ayrıntıları gizle" / "Hide details"
    (`testID="home-review-dropped-toggle-{index}"`, `accessibilityState={{ expanded }}`, `size="sm"`,
    `variant="secondary"`);
  - **placement (F14):** the toggle **and** the list render **outside** the card's grouped `accessible` summary view
    (`:439`), after it inside the `Card` (like the retry/dismiss row, which already sits outside it). Inside the group
    VoiceOver could reach neither the button nor the rows; the summary label keeps only the badge text and hint;
  - the list (`testID="home-review-dropped-{index}-{n}"`), one `Text` per item: "{{type}} · {{width}} m · {{reason}}",
    and "{{type}} · {{reason}}" when `width` is `null`. Type labels: DOOR → `capture.openings.kinds.DOOR`, WINDOW →
    `kinds.WINDOW`, **OPENING → `kinds.PASSAGE`** ("Kapısız geçiş" / "Open passage"; there is no `kinds.OPENING`).
    Reasons `capture.home.review.droppedReasons.*`:
    - `TOO_SMALL` "çok küçük (30 cm’den dar ya da alçak)" / "too small (under 30 cm wide or high)"
    - `TOO_LARGE` "çok büyük (6 m’den fazla)" / "too large (over 6 m)"
    - `INVALID_SIZE` "ölçüsü okunamadı" / "its size could not be read"
    - `NO_WALL` "bir duvarla eşleşmedi" / "not matched to a wall"
    - `OFF_WALL` "duvarına sığmadı" / "did not fit on its wall"
    - `COVERED` "yanındaki pencereyle üst üste geldi; kalan parçası çok dar" / "overlapped the window next to it; the
      rest was too narrow"
    - `LIMIT` "odadaki 20 açıklık sınırını aştı" / "over the limit of 20 openings per room"
  - without items (old ledger): `capture.home.review.droppedNoDetails` "Bu tarama için ayrıntı yok." / "No details for
    this scan."

### 8.3 Tests
- `openingOverlaps.test.ts`: a dropped entry carries its winner's type; same-type merge → no `dropped` entry
  (existing); `merged` counts a harmless covered loser once and a door under a window not at all; `isHarmlessCover`
  truth table (3 × 3 types).
- `captureNormalizer.test.ts`: one fixture per reason with type and width; a NaN width → `INVALID_SIZE`, `width: null`;
  door under a wider window → `COVERED` drop, counted; window under a door, door under a passage → no drop,
  `OPENINGS_MERGED` count + 1; a manual mark dropped by the sweep or the cut stays in `MARKS_DROPPED` with no item; 25
  scanned openings → 5 `LIMIT` items; 25 drops → count 25, items 20.
- `summaryStorage`: a stored `OPENINGS_DROPPED` without `items` still parses; with items round-trips; an item with an
  unknown reason is rejected.
- `homeUploader.test.ts`: items stored and removed with the count; `droppedItemsOf` drops a malformed entry (unknown
  type, width `"1"`, width 99) and keeps the valid ones, max 20.
- `homeCaptureScreens.test.tsx`: new badge and hint texts (TR/EN, `_one`/`_other`); toggle shows the rows with type,
  width, reason; OPENING shows "Kapısız geçiş"; a `null` width shows no "m"; the toggle and rows are outside the
  `accessible` summary view (not descendants of it) and the toggle has `expanded`; old ledger → "no details".

## 9. Accessibility (all parts)
- Every new control ≥ 44 pt with a label; new texts use `maxFontSizeMultiplier={MAX_FONT_SCALE}`; the editor keeps
  `accessibilityViewIsModal`.
- Swipe has two non-gesture equivalents: "Vazgeç" and the escape gesture (§3.4); the confirm is the native alert.
- Plans and the handle stay hidden from VoiceOver; marking is hidden while a screen reader runs; the summary line,
  fields, steppers and the drop list carry the same information as text.
- Steppers announce their new value once; mark results announced once; errors through `announceError`.
- The drop-details toggle and rows sit outside the card's grouped summary, so VoiceOver reaches them (F14).
- Mark mode never auto-starts until the screen-reader state is known (F6).
- Reduced motion: no spring on the sheet, no animated camera.

## 10. Owner's open questions (answers; nothing implemented here)
1. **Window opening direction and sliding direction.** Not modelled: the swing is a choice only for a plain door
   (`openingEdits.ts:79-81`), and sliding doors and folding glazing are forced to `NONE` (`:55`). These belong to the
   opening **products** — tilt-and-turn, side-hung, sliding left/right — in ClickUp
   [z8tj1htfkb](https://app.clickup.com/t/z8tj1htfkb) (door, window and glazing products per opening type), related to
   Katalog v2 z8tj1hpghn (products bound to openings). Deferred there.
2. **Partial wall between the entrance and the open kitchen.** RoomPlan does not report it as a wall of the room
   polygon, so the opening review cannot show it. It goes to `RoomDocument.structures` with `kind: WALL`
   (`scene-schema/src/index.ts:219, 279`): scanned interior walls are M8-10 (`docs/tasks/mobile/M8-10-scan-structures.md`),
   drawn ones are the editor's interior walls; the home-level split of an open plan (entrance vs kitchen as zones or a
   partition) is P3-4 ("open plan, zones, partitions", `docs/tasks/mobile/P3-00-vision.md:150`). Recommendation: P3-4
   for the home model, M8-10 / editor structures for the wall itself.
3. **Passage wall thickness.** RoomPlan walls reach us as polygon edges without thickness; `RoomDocument` has no
   per-wall thickness (`scene-schema/src/index.ts:264`), and 3D uses a fixed 0.10 m (`scene-engine/src/extrude.ts:27`).
   A passage is a span on that edge, so it ignores thickness. A per-wall thickness can come later from the editor's wall
   thickness work (owner's M7-15; no spec for it in this worktree, not verified here).
4. **A door that closes either the stair entrance or a shelf.** Keep it as kind **Kapı** on the stair-side wall (it is
   the room's real opening, and a door link there stays meaningful). The shelf side is furniture access, not a room
   opening: if RoomPlan reported a second opening there, **"Bu açıklığı gizle"**.

## 11. Parts and order
| Part | Work | Depends on | Reviewers |
|---|---|---|---|
| **2f7a** texts | §5 | — | code, mobile UX |
| **2f7b** steppers + sill default | §4 | 2f7a (labels) | code, mobile UX, accessibility |
| **2f7d** drop details | §8 | — | code, mobile UX, iOS/capture |
| **2f7c** swipe to close + shared test mock | §3 (the `src/test-utils/` mock lands here and is reused by 2f7e/2f7f) | 2f7b (same editor area) | code, mobile UX, accessibility |
| **2f7e** zoomable preview + start label | §6 | 2f7c (shared mock) | code, mobile UX |
| **2f7f** mark on plan | §7 | 2f7e | code, mobile UX, accessibility |

Order: **2f7a → 2f7b → 2f7d → 2f7c → 2f7e → 2f7f.** 2f7d touches only the import, ledger and card, so it can run in
parallel with 2f7b/2f7c. Each part is half a day to a day and ends with the mobile Jest suite (the 2f2–2f6 tests stay
green) and `tsc`. One phone run after 2f7f (results in `P3-2f-validation.md`).

**Owner phone protocol** (iPhone, EN UI; **Android is not phone-tested** in this round — the `GestureHandlerRootView`
in the Modal and the back-button path are covered by Jest only):
1. Open an opening, change nothing, swipe down on the handle: it closes. Change the width, swipe: the alert asks; "Keep
   editing" keeps the change, "Discard changes" closes. A short upward drag on the handle does nothing.
2. Swipe while the keyboard is open: no jump; scrolling the fields never closes the sheet.
3. Height and sill ±5 cm with VoiceOver: values announced; limits disable the buttons; a height above the ceiling goes
   to ceiling − sill with one "−".
4. Add Sabit cam after editing the width: sill 0.90 shown in the field; set it to 0 with the steppers; save works.
5. **F15:** reopen a door added earlier (saved), make it Pencere: sill 0.90. A scanned door made Sabit cam keeps 0.
6. Read the sill, swing and split help texts in EN.
7. "Turn part of a wall into a passage" from the list: mark mode starts by itself; tap start and end on the enlarged
   plan; the numbers match; "Start" is next to the dot.
8. **Corner start:** start the mark right at the wall's start corner: it stays on the selected wall and snaps to 0.
9. **Short wall:** mark on a wall under 1 m (zoom in first); a span under 30 cm is refused with the message.
10. **Pinch → keyboard → mark:** pinch-zoom the preview, tap the width field (the preview shrinks), then press Mark: the
    keyboard closes, the plan expands and focuses the wall, the lines are not thicker than at 1×.
11. Extend a window by marking its new span (its kept edge snaps).
12. **Neighbour-door add:** "Add a door here" opens the editor **without** mark mode, with the neighbour's width.
13. **VoiceOver on:** the Mark button is absent; an add from the list does not start mark mode; the escape gesture
    closes the editor (asking when dirty).
14. **Drop details (needs a fresh home scan** — older rooms only have a count): a room with the badge shows "Show
    details" with type, width and reason; a room whose only drop was a covered window shows no badge. Rooms from earlier
    scans keep their old badge and show "No details for this scan".
15. Tap outside a Tür dialog: it closes.

## 12. Decisions and open points
Accepted by the orchestrator (2026-11-01, rev 1 review): the Q1–Q5 defaults.
- **Q1** Cancel ("Vazgeç") stays immediate; only swipe, Android back and escape ask.
- **Q2** Harmless covers (all but a DOOR/OPENING under a WINDOW) move from `OPENINGS_DROPPED` to `OPENINGS_MERGED`
  (§8.1).
- **Q3** Scanned openings keep their sill on a retype; manual/added ones get the window default (widened by F15, §4.2).
- **Q4** Mark mode snaps to wall ends and opening edges (own edges included, F10), on top of the 1 cm grid.
- **Q5** The mark button is hidden while a screen reader runs (fields are the path).

Decided in the rev 1 review (F15, F16): the sill default for manual/added openings also after reopening; height "−"
above the ceiling jumps to ceiling − sill; the folding 0.30 m floor is a stepper rule only; tap 2 on no wall says
"Duvara dokun"; focusing a field ends mark mode.

Still open:
- whether the Modal's own slide-out looks right after a swipe (§3.2 step 2), checked on the phone;
- openings without `captureConfidence` from a v1 scan or a merge count as manual for F15 (accepted limit, §2).
