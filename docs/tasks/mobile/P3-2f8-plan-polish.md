# P3-2f8 — Plan polish: selected wall, zoom glitch, drag handles

Status: spec **rev 2**, 2026-11-01. The architect approved rev 1 with changes. All of them are applied here (changelog
below), and Q1–Q3 are decided (§7). Follow-up to [P3-2f7-review-ux-2.md](P3-2f7-review-ux-2.md) (2f7a–2f7f committed,
latest code `0e9a07d0`; HEAD `c4c4ebf0` adds docs only). Branch: `feature/p3-0-home-model`. Source: the owner's E6
phone test of the opening editor's enlarged, zoomable preview (`capture/OpeningList.tsx`) on an iPhone with the EN UI,
so every string is given in TR and EN. All paths below are under `apps/mobile/src/` unless stated. Library paths are
under `node_modules/.pnpm/<package>@<version>*/node_modules/<package>/`.

Owner feedback, in short:
1. The selected wall is drawn all orange, so he cannot tell plain wall from glass or door. Keep the length label.
   "Nice to have": keep it small.
2. After pinching in and out the plan rendering breaks; the reset button restores it.
3. After marking start and end, both ends should be handles he can drag along the wall (and drag the whole span).

**Rev 2 changelog** (architect review of rev 1)
- R1 §4.1: `font` is never empty (`textAnchor` goes into it), so the animated `fontSize` *always* loses on iOS. The
  stale size is the **first render's** (placeholder width 360), so labels are also wrong at zoom 1 whenever the canvas
  is not 360 pt wide. The zoom-1 check is added to phone step 2, and so is the rule never to animate
  `fontSize`/`fontWeight` on react-native-svg (§4.4).
- R2 §5.3: a grab offset is stored for start, end and body (`grab = along(touch-down) − edge`), so the bar does not
  jump to the finger.
- R3 §5.7: `gestureMocks` gets `Race` and `Exclusive` plus a `lastGestureWith(kind, configKey)` selector, and the
  `lastGesture('Pan')` assertions in `capturePlan.test.tsx` migrate to it.
- R4 performance: `scheduleOnRN` calls are coalesced (one in flight, latest value wins). Projected corners and wall
  endpoints are memoised and `WallLengthLabel` is `React.memo`. The offset-field remount is accepted explicitly, which
  corrects the rev 1 claim in §5.4.
- R5 §5.4 `dragSpan`: no handles on a wall shorter than `MIN_WIDTH`; body clamp `max(0, wallLength − width)`; the
  value is rounded to millimetres before it is clamped; body snap counts only real target hits, and a tie goes to the
  smaller delta; minimum width `min(MIN_WIDTH, current width)`. Each case has a unit test.
- R6 §3.1: every halo is drawn in one pass before the wall bodies. The Q3 fallback is recorded.
- R7 §5.3: a second finger during an active drag is ignored; phone step 6 is reworded.
- R8 §5.3: the final call is emitted from `onFinalize` when a target was active, and a cancel keeps the last value.
  `phase` is dropped.
- R9 §5.3: `spanHandleHit` excludes the reset-overlay corner.
- R10 §5.3 implementation notes: plain captured wall geometry on the UI thread (never `wallsOf`); the dragged-bar
  state is set through `scheduleOnRN` on activate and finalize; the dedupe value lives in a shared value.
- R11 §5.5: the `dragHelp` strings now include the two-finger pan.
- Five claim fixes: §5.4 remount, §4.1 zoom-1 size, §4.1 staleness, §5.6 48 pt target, §5.7 mock work.

## 1. Goal, non-goals
**Goal:** the selected wall reads as "this wall" without hiding what is on it; the plan looks the same at every zoom
and canvas size; a marked span can be fine-tuned by dragging its ends or its middle on the enlarged plan.

**Non-goals:**
- drag handles in the web editor (ClickUp z8tj1htfka "drag handles"; **this spec is only the mobile review part of
  it**; no ClickUp post without authorisation);
- one-finger panning of the plan (Q2: no);
- handles on the home plan (`capture/HomeRoomOpenings.tsx:247`) or the single-room review plan
  (`app/rooms/capture-review.tsx:132-140`); both stay tap-only;
- per-type opening colours: today every opening is copper and the type is told by stroke width, dash and swing arc
  (§2); 2f8a keeps that encoding;
- Android phone testing (Jest only, as in 2f7).

## 2. Verified code state (2026-11-01, `0e9a07d0`)
| What | Where | Finding |
|---|---|---|
| Selected wall stroke | `rooms/FloorPlanCanvas.tsx:224-225` | `stroke = danger ? danger : selectedWall === i ? copper[600] : ink[950]`; width `(wallNumbers && selected ? 8 : 5) * k` |
| Opening strokes | `FloorPlanCanvas.tsx:243-250` | white underlay `8 * k`; then `copper[600]` if `highlightOpeningId`, else `copper[500]`; width `(highlight ? 8 : WINDOW ? 5 : 2) * k`; passage `strokeDasharray="6 4"` (**not** scaled by `k`); door arc `copper[600]`, `2 * k` |
| Effect of both in the editor | `capture/OpeningList.tsx:596-597` | the preview passes `wallNumbers`, `selectedWall={keptPart.wallIndex}` and `highlightOpeningId` of the draft, so wall body and edited opening are both `copper[600]`, 8 wide: the owner's "all orange" |
| Number badge, length label | `FloorPlanCanvas.tsx:262-271`, `:24-34`, `:226` | selected badge filled copper; one `WallLengthLabel` per wall, rendered inside the per-wall `G` (`:219-228`) |
| Other `wallNumbers` callers | `capture/HomeRoomOpenings.tsx:247-248`, `app/rooms/capture-review.tsx:133-137` | same selected-wall styling; both also pass `highlightOpeningId` |
| Initial width | `FloorPlanCanvas.tsx:71, 196` | `useState(360)` placeholder until `onLayout` reports the real width |
| Label animation | `FloorPlanCanvas.tsx:28-33`; `rooms/canvasTransform.ts:8-49` | `useAnimatedProps` returns `{ x, y, fontSize }` for an `AnimatedText` (`textAnchor="middle"`); `fontSize = 14·svgPerPoint / zoom` (`canvasTransform.ts:10`); layout and viewport clamp sized from it (`:11-13, 41-48`) |
| Label inputs per render | `FloorPlanCanvas.tsx:220-221, 226` | `start`, `end` and `corners={points.map(project)}` are new arrays each render |
| Canvas transform | `FloorPlanCanvas.tsx:125-128, 197`; `canvasTransform.ts:63-77` | one `AnimatedGroup` with `{ matrix }` (native) / `transform` string (web); `screenToPlan` inverts `canvasMatrix` |
| Pinch, pan, committed zoom | `FloorPlanCanvas.tsx:116-119, 81, 160-161` | pinch sets `zoom` live, `committedZoom` only in `onEnd` (`:118`); 2-finger pan (`minPointers(2)`, `:119`); `k = 1 / committedZoom` in zoomable mode |
| Strokes **not** scaled by `k` | `FloorPlanCanvas.tsx:203, 205, 211-212, 215, 218, 248` | raised area stroke 2 and label `labelFontSize`; object strokes 4/1; structure 4; ceiling 2 + dash `6 4`; passage dash `6 4` |
| `viewport` object | `FloorPlanCanvas.tsx:101` | a new object each render, captured by both animated-props worklets (`:29`, `:126`) |
| Resize rescale, reset | `FloorPlanCanvas.tsx:132-152, 153-157, 293-296` | `tx/ty` rescaled only on a width change; reset sets zoom 1, offset 0, `committedZoom` 1 |
| Reset corner | `FloorPlanCanvas.tsx:22, 106` | `RESET_CORNER = 48`; taps in the top-right 48 pt square are ignored while the overlay shows |
| Mark tick | `FloorPlanCanvas.tsx:178-185, 289-290` | 16 pt copper tick across the wall at `markAlong`, sized by `pt` |
| Tap → wall | `FloorPlanCanvas.tsx:103-115` | `screenToPlan`, then `wallHitAtPoint` with 22 pt tolerance; `onWall(index, along, metresPerPoint)` |
| Mark flow | `OpeningList.tsx:437, 442-484` | `canMark = screenReader === false && !splitMode && !disabled`; `markTargets` (`:462-465`) = other openings' edges + the draft's own edges; `onMarkWall` → `markedSpan` → `programmatic()` |
| Snap and minimum | `capture/openingEdits.ts:140, 354-385` | `MIN_WIDTH = 0.3`; `markSnapDistance` 5–10 cm (≈ 8 pt); `markSnap` = 1 cm grid, clamp to wall, nearest target; `markedSpan` refuses < 0.30 m |
| Draft setters | `OpeningList.tsx:328-329, 370-380` | `rebase` (draft + base), `programmatic` (also remounts the length fields), `setWidth` (anchored resize), `setOffset` |
| Length fields | `OpeningList.tsx:669, 679` | width key `width-${revision}`, `syncKey={stepSync.width}`; offset key `offset-${draft.wallIndex}-${draft.width}-${revision}`, so **the offset field remounts on every width change** |
| Steppers (VoiceOver path) | `OpeningList.tsx:383-393, 412-422, 670, 681` | width and offset ±5 cm with the same clamps; `step` bumps `stepSync` (`:420`) |
| Sheet swipe | `OpeningList.tsx:568-577, 580-585` | its own `GestureDetector` on the 20 pt handle bar only; the preview is outside it and outside the `ScrollView` (`:592-626`) |
| Preview a11y | `OpeningList.tsx:594-595` | preview hidden from screen readers (`accessibilityElementsHidden`) |
| Test mocks | `test-utils/gestureMocks.ts:29, 43-47, 49-63, 72-75, 116-119` | kinds `Tap/Pinch/Pan/Simultaneous` only; `lastGesture(kind)` returns the most recent of a kind; unknown builder calls (e.g. `manualActivation`) are recorded in `config`; `useAnimatedProps` runs only on render |
| Pan assertions today | `__tests__/capturePlan.test.tsx:220, 224` | `lastGesture('Pan')!.enabled`, which would hit the new handle pan once it exists |
| Libraries | `apps/mobile/package.json:43, 44, 47, 50` | gesture-handler `~2.32.0`, Reanimated `4.5.1`, react-native-svg `15.15.4`, worklets `0.10.1` |

## 3. Part P3-2f8a — selected wall styling (small)
### 3.1 Drawing (`FloorPlanCanvas.tsx:219-251`, only with `wallNumbers`)
- **Halo pass first (R6):** before the per-wall loop, one `G` draws the halo of the selected wall (if any, and not
  `danger`): a `Line` with `stroke={colors.copper[100]}`, width `14 * k`, `strokeLinecap="round"`,
  `testID="plan-selected-wall-halo"`. Because every halo comes before every wall body, a neighbour's body is never
  covered by the halo at a shared corner.
- **Bodies:** the wall `Line` as today, but the selected one gets `stroke={colors.ink[950]}` and width `8 * k`
  (thicker dark ink). Non-selected walls stay `ink[950]` at `5 * k`, and a danger wall stays red with no halo.
- **Openings on top**, in their type encoding (`:243-250`): white gap `8 * k` (it equals the body, so the halo still
  frames the gap), then window 5, door 2 + swing arc, passage 2 dashed.
- The **edited opening** (`highlightOpeningId`) keeps its type encoding too, in `copper[600]` and **2 units wider**
  than its type (window 7, door 4, passage 4 dashed), instead of a flat 8 that hid its type. Without `wallNumbers`
  the highlight stays as today (`capturePlan.test.tsx:21-29` unchanged).
- Badge (`:262-271`) and length label (`:226`) unchanged.
- **Q3 fallback:** if the phone shows `copper[100]` too faint on the emerald floor fill, use `copper[500]` with
  `strokeOpacity={0.4}`. This is decided on the phone (step 1) and is a one-line change.

Applies to all three `wallNumbers` callers (§2).

### 3.2 Strings
`capture.openings.planHelp` (`tr.json:1182`, `en.json:1185`):
- TR: "Plandaki numaralar duvar numaraları. Seçili duvar kalın ve turuncu kenarlı çizilir; ● Başlangıç ve ok, duvarın
  nereden başladığını ve hangi yöne gittiğini gösterir."
- EN: "The numbers on the plan are the wall numbers. The selected wall is drawn thicker with an orange outline;
  ● Start and the arrow show where the wall starts and which way it runs."

### 3.3 Tests (`capturePlan.test.tsx`)
- with `wallNumbers` + `selectedWall`: the halo is rendered before **all** wall lines (render order); the selected
  wall line is `ink[950]` width 8 and the halo `copper[100]` width 14; a `danger` selected wall is red with no halo;
  without `wallNumbers` there is no halo;
- the highlighted window/door/passage on the selected wall is `copper[600]` at widths 7/4/4, and the passage is still
  dashed; the other openings are `copper[500]` at 5/2/2;
- zoomable with `committedZoom` 2: halo 7, body 4.

## 4. Part P3-2f8b — zoom render glitch
### 4.1 Finding: the most probable cause
**On iOS, the wall-length labels never get their animated font size.** They are animated by setting `fontSize` (with
`x`, `y`) as an animated prop on an SVG `Text`. react-native-svg's iOS Fabric code always overrides an animated
top-level `fontSize` with the stale `font` object React holds. Chain of evidence:
1. `WallLengthLabel` animates `{ x, y, fontSize }` (`FloorPlanCanvas.tsx:28-33`), with
   `fontSize = 14·svgPerPoint / zoom` (`canvasTransform.ts:10`). The text should therefore stay 14 pt on screen
   inside the zoomed group.
2. Reanimated computes the hook's `initial` value **once, on the first render** (`react-native-reanimated/src/hook/
   useAnimatedStyle.ts:530-548`). It copies that value into the component's plain props **on every React render**
   (`src/createAnimatedComponent/PropsFilter.tsx:104-108`). On the first render `width` is still the placeholder 360
   (`FloorPlanCanvas.tsx:71`) and zoom is 1. React therefore always renders `SvgText fontSize={14·600/360}` ≈ 23.3
   SVG units, and that value never updates: not on a layout to the real width, not on a zoom.
3. react-native-svg folds a plain `fontSize` and `textAnchor` (and the other font props) into a `font` object prop
   (`src/lib/extract/extractText.tsx:73-111, 177`). With `textAnchor="middle"` that object is **never empty**.
4. On iOS every props update of a text node runs `setCommonTextProps` → `setCommonGroupProps`
   (`apple/Text/RNSVGText.mm:56-60`; `apple/Utils/RNSVGFabricConversions.h:156-176, 202-204`). The top-level
   `fontSize` (Reanimated's animated value) is applied first (`:160-163`), and then the `font` object replaces it
   whenever it has entries (`:168-175`), which is always. Reanimated's updates merge into the existing shadow-node
   props, which still hold React's `font`, and are re-applied onto React commits
   (`Common/cpp/reanimated/Fabric/ReanimatedCommitHook.cpp:90-95`). **The animated `fontSize` always loses on iOS.**

Result: on iOS the labels are drawn at a fixed ≈ 23.3 SVG units inside the group, which is scaled by the live zoom.
- **At zoom 1** the on-screen size is `14 × 360 / canvasWidth` pt, which is right only for a 360 pt canvas. The
  collapsed editor preview is about 262 pt wide (210 × 600/480, `OpeningList.tsx:213`), so its labels are about 19 pt
  instead of 14. The enlarged preview is wider than 360 on most iPhones, so its labels come out smaller.
- **When zoomed** the error multiplies by the zoom (about 4× at 4×). The position and the viewport clamp are computed
  for the intended 14 pt (`canvasTransform.ts:11-13, 23, 41-48`), so the oversized labels run over walls, corners,
  badges and each other and past the clamped edge: the plan "breaks".
- **Reset** returns to zoom 1, where the error is only the width factor. It looks "repaired" because the gross part
  goes away. The same happens after the Mark focus zoom (`wallFocusCamera`, up to 4×).

**Contributing (verified in our code, fixed in the same part):** in zoomable mode six drawings are not divided by `k`
and so grow with zoom (raised area stroke and label, object strokes, structure stroke, ceiling stroke and dash,
passage dash: `FloorPlanCanvas.tsx:203, 205, 211-212, 215, 218, 248`). At 4× they are 4× thick.

**Ruled out (with evidence):**
- *Transform composition:* `screenToPlan` is the exact inverse of `canvasMatrix` (`canvasTransform.ts:63-77`, covered
  by `canvasTransform.test.ts`). The group's `matrix` is an array, and Reanimated's `shallowEqual` never finds a new
  array equal (`src/hook/utils.ts:20-35`, used at `useAnimatedStyle.ts:304`), so the matrix is re-sent on every mapper
  run and cannot stay stale.
- *Stroke scaling by committed zoom:* by design `k` follows `committedZoom` only at pinch end (`:118`, 2f7 F7). Lines
  thicken during a pinch and settle at the end, which is a transient and does not need a reset.
- *Camera rescale on resize* (`:148-151`): runs only when `width` changes, and a pinch does not change the width.
- *viewBox / aspect mismatch:* `viewport.height = width·H/W` (`:101`) and the view's `aspectRatio: W/H` (`:196`) agree.

Confidence: the override is read from the installed library source but not yet seen in a debugger. Phone step 2
records the label size at zoom 1 (collapsed and enlarged) and at 4× before the fix. If the labels are neither
oversized at 4× nor off-size at zoom 1, the implementer stops and reports before changing anything else.

### 4.2 Fix
- **Labels via a matrix, not an animated font size.** `WallLengthLabel` renders
  `<AnimatedGroup animatedProps={labelProps}><SvgText x={0} y={0} fontSize={14 * W / width} …>{text}</SvgText></AnimatedGroup>`.
  The font size is a plain React prop that follows `width` on each render, so it is not frozen at the first render.
  The group's animated props are `{ matrix: labelMatrix(layout, zoom.value) }` on native, or the same as a
  `transform` string on web (as at `:127`). A new pure worklet in `canvasTransform.ts`:
  `labelMatrix(layout, zoom) = [1/zoom, 0, 0, 1/zoom, layout.x, layout.y]`. `wallLabelLayout` is unchanged. The text
  is drawn at 14·svgPerPoint and scaled by 1/zoom about its anchor, so it is 14 pt on screen at any zoom and canvas
  width. This uses the same `matrix` prop path the canvas group already uses successfully.
  `testID="wall-label-N"` stays on the `SvgText`; the group gets `wall-label-group-N`.
- **Divide the six remaining drawings by `k`** in zoomable mode: strokes × `k`, dashes as `` `${6 * k} ${4 * k}` ``,
  and the raised label at `labelFontSize * k`. With `k = 1` (non-zoomable) nothing changes.
- **Stable inputs (R4):**
  - `viewport` via `useMemo(..., [width])` (`:101`);
  - the projected corners and each wall's projected endpoints via `useMemo` on `[points, ox, oz, scale]` (today they
    are new arrays each render, `:220-221, 226`);
  - `WallLengthLabel` wrapped in `React.memo`.

  With these, the label mappers are not restarted on every render of the editor
  (`useAnimatedStyle.ts:491, 521-522, 599-604`). This matters for 2f8c, where a drag re-renders the editor once per
  centimetre. It is churn reduction, not the fix.

### 4.3 Tests
- `canvasTransform.test.ts`: `labelMatrix` maps (0,0) to `(layout.x, layout.y)`. Combined with `canvasMatrix` at zoom
  0.5, 1 and 4 and canvas widths 262 and 390, the on-screen font size is 14 pt.
- `capturePlan.test.tsx` (zoomable):
  - `wall-label-0` has a static `fontSize` of `14·W/width` and follows a new `onLayout` width;
  - after a mocked pinch to 4 and a re-render, the `wall-label-group-0` matrix is `[0.25, 0, 0, 0.25, x, y]`, with
    `x, y` from `wallLabelLayout`; after reset it is `[1, 0, 0, 1, x, y]`;
  - re-rendering with the same document and width does not re-render `WallLengthLabel` (memo; a render counter via
    `jest.spyOn`).
- After a pinch to 2: raised, object, structure and ceiling strokes, the raised label and both dash patterns are half
  their zoom-1 values. Without `zoomable` the shape snapshot (`capturePlan.test.tsx:102`) is unchanged.
- Blind spot: the iOS `font` override cannot be reproduced in Jest (`gestureMocks.ts:18-19`), so it is a phone step.

### 4.4 Rule for later work
**Never animate `fontSize` or `fontWeight` (or any prop that react-native-svg folds into `font`) through
`useAnimatedProps` on a react-native-svg element.** On iOS the static `font` object overrides it. To change text size
with zoom, scale a wrapping `G` by `matrix`, as §4.2 does. Add this as a one-line comment above `WallLengthLabel`.

## 5. Part P3-2f8c — draggable span handles
### 5.1 When handles show
In the editor preview while `expanded && !keyboardShown && canMark && !mark` (`OpeningList.tsx:425, 437`), for the draft's kept part
(`keptPart`, `:325`). This covers "after marking start and end" (mark mode ends with `endMark()` in `onMarkWall`) and
an existing opening opened on the enlarged plan (Q1: yes). There are no handles:
- while marking, in split mode or when disabled;
- while a screen reader runs;
- when the wall is shorter than `MIN_WIDTH` (R5);
- when `keptPart`'s offset or width is not finite (half-typed).

### 5.2 `FloorPlanCanvas` API (opt-in)
```ts
/** P3-2f8c: draggable ends of a span on a wall (zoomable only). `along` is metres from the wall start, clamped to it. */
spanHandles?: {
  wallIndex: number; offset: number; width: number;
  /** Called while dragging (coalesced, latest wins) and once more from `onFinalize`. */
  onDrag: (target: 'start' | 'end' | 'body', along: number, metresPerPoint: number) => void;
};
```
**Drawing:** at `offset` and `offset + width`, a bar across the wall (like the mark tick, `:178-185`), 28 pt long
(14 pt each side along `inwardNormal`), `copper[600]` 4 pt with a white 7 pt halo under it, round caps, sized by `pt`.
The dragged bar is 6 pt (React state `activeHandle`, §5.3). `testID="plan-span-handle-start"` /
`"plan-span-handle-end"`. These are visual only: the hit area is computed (§5.3), not drawn.

### 5.3 Gesture (react-native-gesture-handler + Reanimated)
`handlePan = Gesture.Pan().enabled(!!spanHandles && zoomable).manualActivation(true)`. The callbacks:
- **`onTouchesDown`** (first touch only; later touches, see "second finger" below):
  - Run the pure worklet `spanHandleHit(touch, geometry, camera, viewport, 24)` (new, in `canvasTransform.ts`). It
    projects both bar points to screen points with `canvasMatrix` and returns:
    - `'start'` or `'end'` when the touch is within **24 pt** of that bar (the nearest wins when both are);
    - `'body'` when the touch is within 24 pt of the span segment and farther than 24 pt from both bars;
    - `null` otherwise, and also when the touch is inside the reset-overlay corner (`x ≥ width − RESET_CORNER &&
      y ≤ RESET_CORNER`, while `cameraChanged`; R9).
  - If the result is `null`, call `stateManager.fail()`.
  - Otherwise store in shared values: the target, the down point, and **`grab = along(touch-down) − edge`**, where
    `edge` is `offset` for `'start'` and `'body'` and `offset + width` for `'end'` (R2). A touch 15 pt beside a bar
    therefore does not move it until the finger moves.
- **`onTouchesMove`:**
  - A second touch **before** activation calls `fail()`, so pinch and the two-finger pan proceed as today.
  - Otherwise `activate()` once the touch has moved ≥ 6 pt from its down point. A still touch never activates.
- **`onStart`** (activation): `scheduleOnRN(setActiveHandle, target)` (R10).
- **`onUpdate`:**
  1. `screenToPlan`, project onto the wall, then `along − grab`, clamped to `[0, length]` for the bars or to
     `[0, length − width]` for the body.
  2. **Dedupe:** if `round(value·100)` equals the shared value `lastSentCm`, skip. Otherwise store it.
  3. **Coalesce (R4):** a shared `pending` flag and a shared `latest` value. Every update writes `latest`. Only when
     `pending` is false does it set `pending = true` and call `scheduleOnRN(deliver)`. On the JS side, `deliver`
     reads `latest`, calls `onDrag(target, along, metresPerPoint)` and clears `pending`. At most one call is in
     flight, and the latest value wins.
- **`onFinalize`** (R8): if a target was active, emit one final `onDrag` with the last computed value, whether the
  gesture ended or was cancelled, so the span keeps where the finger left it. Then reset the shared state, and
  `scheduleOnRN(setActiveHandle, null)`. There is no `phase` argument.
- **Second finger during an active drag (R7):** ignored. The handle pan stays active and keeps following its first
  pointer (RNGH Pan tracks the average of pointers; set `averageTouches(false)` so it follows the first one). It does
  not start a pinch, because the race below has already cancelled the pinch.
- **Composition:** `Gesture.Race(handlePan, Gesture.Simultaneous(tap, pinch, pan))` (`:195`). Once a handle drag is
  active, pinch, pan and tap are cancelled; before that, two fingers fail the handle pan. The canvas has **no
  one-finger pan** (Q2: no; two-finger pan only, `:119`), so a one-finger touch away from a handle does what it does
  today: nothing, or a tap while marking. The sheet swipe lives only on its handle bar (`OpeningList.tsx:580-585`), so
  there is no conflict with it.

**Implementation notes (R10):**
- `spanHandleHit` and the touch→`along` projection run on the UI thread with **plain captured geometry**: the wall's
  `start`, `dir`, `length` as numbers, the span's `offset` and `width`, `ox`, `oz`, `scale`, and the memoised
  `viewport`. They never call `wallsOf` or other non-worklet engine code.
- The geometry object is rebuilt with `useMemo` when the span or wall changes, and the gesture reads it from the
  closure.
- `activeHandle` is React state, set only from `onStart` and `onFinalize` through `scheduleOnRN`.
- `lastSentCm`, `pending`, `latest`, `target` and `grab` are shared values, never React state.

### 5.4 Editor (`OpeningList.tsx`)
- Pure `dragSpan(span, target, along, wallLength, targets, snapDistance)` in `openingEdits.ts`, next to `markSnap`:
  - `minWidth = min(MIN_WIDTH, span.width)`, so a span that is already narrower is never forced wider (R5);
  - `'start'`: `s = markSnap(along, …)`, round to mm, then clamp to `[0, end − minWidth]`; the end stays;
  - `'end'`: `e = markSnap(along, …)`, round to mm, then clamp to `[start + minWidth, wallLength]`; the start stays;
  - `'body'`: the width stays and the candidate offset is `along`, which already has the grab removed:
    - snap: compute the start edge's and the end edge's distance to the nearest **real target** (another opening's
      edge or a wall end) within `snapDistance`. Only an edge with such a hit can snap. If both hit, the smaller
      delta wins, and on a tie the start edge. With no hit, use the 1 cm grid;
    - then round to mm and clamp to `[0, max(0, wallLength − width)]`;
  - the order is always **round to mm, then clamp**, so the clamped edge never lands past the wall by a rounding
    step.
- **Targets for a drag** are the other openings' edges on that wall plus the wall ends, **not the draft's own edges**.
  `markTargets` includes them (`:462-465`); during a drag they would pin the handle where it started.
- `onDrag(target, along, mpp)`:
  - call `rebase({ ...draft, ...dragSpan(…, markSnapDistance(mpp)) })`;
  - bump `stepSync.width` and `stepSync.offset`;
  - call `setUntouched(false)` and `setWholeWall(null)`.

  The width field re-shows without a remount through `syncKey` (`:669`). **The offset field remounts whenever the
  width changes**, because its key contains `draft.width` (`:679`). During a start or end drag it therefore remounts
  about once per centimetre. This is **accepted**: the keyboard is dismissed while the plan is enlarged
  (`OpeningList.tsx:430-433` `toggleExpanded`), and handles are hidden while the keyboard shows (§5.1), so no focus or half-typed text is lost. A body drag leaves the width
  unchanged and does not remount it. The preview summary line updates live. Overlaps with neighbours are allowed
  while dragging and shown by the editor's normal checks, as for typed or marked values.
- Pass `spanHandles` only under §5.1's condition, with `keptPart`'s wall, offset and width.

### 5.5 Strings
`capture.openings.dragHelp` replaces `zoomHelp` in the line under the controls while handles show:
- TR: "Uçlardaki çubukları sürükleyerek genişliği, ortasından sürükleyerek yerini değiştir. İki parmakla
  yakınlaştırıp kaydırabilirsin."
- EN: "Drag an end bar to change the width, or the middle to move it. Pinch to zoom; drag with two fingers to move."

### 5.6 Accessibility
- Handles exist only when `screenReader === false` (`canMark`), and the preview stays hidden from VoiceOver
  (`OpeningList.tsx:594-595`).
- The width and offset fields and their ±5 cm steppers (`:670, 681`) are the VoiceOver path. They use the same clamps
  (`:383-393`).
- No new announcement: with a screen reader off it would not be spoken. Reduced motion: nothing animates.
- **Touch target:** the hit slop is 24 pt from the bar's centre point, so the target is a 48 pt circle around each bar
  point. The bar's 28 pt length lies inside it and does not add to it. On a short span, two bars closer than 48 pt
  share the area, the nearer one wins, and the body is reachable only between them beyond 24 pt from both. On a
  0.30 m span at zoom 1 there may be no body area; zooming in gives it room. Phone step 4 checks a short span.

### 5.7 Tests
- **`gestureMocks.ts` (R3)** gets three changes:
  1. `'Race'` and `'Exclusive'` are added to `GestureKind`, with `Gesture.Race` and `Gesture.Exclusive` factories.
  2. A new selector, `lastGestureWith(kind, configKey)`, returns the most recent gesture of a kind whose recorded
     `config` has that key, e.g. `lastGestureWith('Pan', 'minPointers')` for the canvas pan and
     `lastGestureWith('Pan', 'manualActivation')` for the handle pan.
  3. Fake `stateManager = { activate: jest.fn(), fail: jest.fn(), end: jest.fn() }` objects are passed to `onTouches*`
     by hand in the tests.

  `capturePlan.test.tsx:220, 224` migrate from `lastGesture('Pan')` to `lastGestureWith('Pan', 'minPointers')`.
  No other suite calls `lastGesture('Pan')` today (grep of `__tests__/`). Editor suites that drive the sheet swipe
  should use `lastGestureWith('Pan', 'activeOffsetY')` once the editor renders three Pan gestures.
- **`openingEdits` unit (`dragSpan`):**
  - start and end snap to a neighbour's edge within the snap distance;
  - the start cannot pass `end − 0.30`; the end clamps at the wall length;
  - a span already 0.25 m wide stays draggable with a minimum of 0.25;
  - the body keeps its width, clamps at both wall ends, and on a wall shorter than the span clamps to offset 0;
  - the body snaps only on a real target hit, and with two hits the smaller delta wins (a tie goes to start);
  - a value of 2.9996 on a 3.000 m wall is rounded and then clamped, ending at 3.000 or below;
  - the draft's own old edges are not targets.
- **`canvasTransform` unit (`spanHandleHit`)** at zoom 1 and 3:
  - 20 pt from the start bar gives `'start'`; 30 pt gives `null`;
  - mid-span gives `'body'`;
  - two bars closer than 48 pt give the nearest bar;
  - a touch in the reset corner while `cameraChanged` gives `null`.
- **Grab (R2):** touch-down 15 pt beside the end bar, then `onUpdate` with zero translation: `onDrag` is not called,
  or is called with the unchanged edge, and the width is unchanged.
- **`capturePlan.test.tsx`:**
  - with `spanHandles`, both bars render at `offset` and `offset + width`;
  - touch-down near a bar followed by a 6 pt move calls `activate`; a touch far away calls `fail`; a second touch
    before activation calls `fail`;
  - a second touch after activation is ignored and the drag continues;
  - two `onUpdate`s inside the same centimetre produce one `onDrag`;
  - three updates while one call is pending deliver only the latest;
  - `onFinalize` after a cancel emits the last value once;
  - the dragged bar is 6 pt after `onStart` and 4 pt after `onFinalize`;
  - without `zoomable` the handle pan is `enabled(false)`;
  - no handles on a wall shorter than 0.30 m.
- **`openingReview.test.tsx` / `openingAddMerge.test.tsx`:**
  - after a mark the handles show, and an opening opened with the plan enlarged shows them too (Q1);
  - a mocked end drag updates the width field and the summary; steppers still work afterwards;
  - there are no handles with a screen reader, in mark mode or in split mode.

## 6. Parts, order, phone protocol
| Part | Work | Depends on | Reviewers |
|---|---|---|---|
| **2f8a** selected wall | §3 | — | code, mobile UX |
| **2f8b** zoom glitch | §4 | — | code, mobile UX (iOS rendering) |
| **2f8c** drag handles + mock extension | §5 | 2f8b (label group, memoised geometry, `k` strokes) | code, mobile UX, accessibility |

Order: **2f8a and 2f8b first** (independent, each a few hours), then **2f8c** (about a day). Each part ends with the
mobile Jest suite and `tsc`. One phone run after 2f8c, with results in `P3-2f-validation.md`. Step 2's
before-the-fix screenshots are taken on the current build before 2f8b lands.

**Owner phone protocol** (iPhone, EN UI; Android Jest only):
1. Open an opening on a wall with a window and a door. Check that:
   - the wall is dark and thick with a light orange outline, and no neighbouring wall is covered at the corners;
   - the window, the door with its arc and a passage read as before, and the edited opening is darker orange;
   - the number badge and the length label are there.

   **Q3:** if the outline is too faint, switch to the fallback (`copper[500]`, opacity 0.4) and recheck.
2. **Label size**, with screenshots **before 2f8b and after it**:
   - **zoom 1, collapsed preview:** compare a length label's letter height with the badge digits (13 pt). Before the
     fix the label is expected to be clearly larger. After it, the label is about the same size as the digits (14 pt).
   - **zoom 1, enlarged preview:** the same comparison. Before the fix the label is smaller than 14 pt on an iPhone
     wider than 360 pt.
   - **about 4×:** before the fix the labels are expected oversized. After it, pinch in and out several times and
     pan: the labels stay the same size and next to their walls, and lines are not thicker.
   - **Mark (focus zoom):** the same after the fix.
   - Reset still works.
3. Pinch, then tap a length field (the plan shrinks), then close the keyboard: the plan is intact.
4. Mark a span, then drag the end bar. Check that:
   - the width field and the summary change live in 1 cm steps, and touching beside the bar does not make it jump;
   - near a neighbour's edge the bar snaps, and it stops at 30 cm and at the wall end.

   Drag the start bar the same way. Then repeat on a short span (about 40 cm), zoomed in.
5. Drag the middle of the span: it moves with the same width and stops at the wall ends.
6. Touch about 1 cm beyond a bar and drag: nothing moves. Put two fingers down near a bar at once: the plan zooms and
   pans. While dragging a bar, put a second finger down: the drag continues and the plan does not zoom. A touch in the
   reset button's corner presses reset, not a handle.
7. VoiceOver on: there are no handles, and the width/offset steppers change the span.
8. Swipe down on the sheet's handle bar: it still closes the editor, asking first when there are changes.

## 7. Decisions and open points
Decided by the orchestrator after the rev 1 review:
- **Q1** Handles also on an opening opened without marking: **yes**, whenever the plan is enlarged and marking is
  possible (§5.1).
- **Q2** One-finger pan of the plan away from a handle: **no**. One finger stays for taps, and the two-finger pan is
  the way to move the plan.
- **Q3** Halo `copper[100]`; fallback `copper[500]` with `strokeOpacity` 0.4, decided on the phone (step 1).

Still open:
- If step 2's before-the-fix screenshots show neither the oversized labels at 4× nor the off-size labels at zoom 1,
  the root cause is not confirmed: stop and report before 2f8b is implemented.
- `averageTouches(false)` and keeping the drag with a second finger down (§5.3) are checked on the phone (step 6).
