# P3-6h — Stair editor: owner test feedback (E21–E24)

Status: spec rev 1 (2026-11-09). Branch `feature/p3-0-home-model`. Builds on P3-6a–g (`P3-6-stairs.md`).

**Status (2026-11-10): implemented** on `feature/p3-0-home-model` (committed; branch pushed to origin as a backup on 2026-11-10, no PR). Rev 1 and Rev 2 landed from 2026-11-09 to 2026-11-10 as h1a–h1c, h2a–h2c and h3a–h3c (commits `19fbb8de`, `5cc8c69a`, `aca0adc9`, `4efc1527`, `72fb5971`, `b75e4615`, `6905ba6c`, `8ac28703`, `380e0cc9`, `c8a2eb2a`). Rev 3 (below) followed on 2026-11-10 after the owner's first look at the build. Device test E25 is pending; no result is recorded here yet.

## Source

Owner phone + web test of E21–E24 (2026-11-09):

1. 3B shows ground and floor 1 together; no per-level control in 3B.
2. Choosing the lower/upper room does not show it; zoom is poor; 3D should turn to the chosen room.
3. Placing the stair by tapping lands "randomly"; wants to drag the stair (and rotate).
4. A second stair overlapped the first with no warning.
5. Railings don't match the home; walled sides look wrong; railings stick out at the top end.
6. A railing blocks the room front and pushes into the dollhouse wall.
7. The stair goes below the ground.
8. Web: the plan should stay visible while scrolling the form.
9. "What is inner / outer railing?" — wants pictures showing what each setting changes.

Reference for the owner's home: frames from the owner's own home video, viewed under the owner-home-video permission. They stay outside the repo and are deleted after P3-6h. Only the facts are recorded:

- **Floor 1–2 stair:** U with winders.
  - Outer sides against walls, with no railing there; a round wall handrail on dark brackets instead.
  - Inner (well) side: a solid curved low wall with a continuous white handrail on top that follows the turn.
  - Turned start newel with a ball cap.
  - Upper-floor stairwell guard: white turned balusters, ball-cap newel at the corner.
- **Floor 2–3 stair:** the same wall handrail on the outer side; turned balusters on the inner side with a continuous handrail.

## Root causes (verified)

- **R1 below ground (item 7).** Data problem.
  - Dev home "Evim": the lower space of the stair is the STAIR_HALL "Stairs" with `elevation = -1.001`. The other ground-floor spaces are between −0.18 and +0.14.
  - `homeStairs` uses `lowerY = level.elevation + A.elevation` (homeStairs.ts:84), so the stair starts 1 m below the floor.
  - The captured stair-hall floor was taken from the bottom of a descending stair.
- **R2 random placement (item 3).** The plan fit includes stair footprints (`homePlan` bounds, homePlan.ts:233; unplaced strip at `bounds.maxX + 1`). Every move re-fits, so the plan rescales or shifts under the finger. Same on web (`fit`, HomePlanSvg.tsx:43-50).
- **R3 top end (item 5).**
  - The flight rail ends at the last riser at 0.9 m. The guard starts at 1.1 m, 5–6 cm away, with no join.
  - The low wall ends 0.725 m above the upper floor, open.
  - The handrail box overhangs 2.5 cm at free ends (stairRailings.ts:140, :253, :504, :655; stairWellGeometry.ts:208-209).
  - The dollhouse draws the whole stair mesh, guard included, with the lower level. So with only the lower level shown, the guard floats.
- **R4 into the wall (item 6).**
  - `guardRuns` culls only segments within 5 cm of a wall line and never clips to the upper room polygon. The guard runs inside the wall body (stairRailings.ts:498-545).
  - Side rails know nothing about lower-level walls; walls are known only through manual `wallSide`.
- **R5 overlap (item 4).** The only home-level check is the duplicate space pair (stairEditor.ts:620). Footprints are never compared.
- **R6 3B (items 1–2).**
  - The editor forces `levelId = upper level` (EmbedHomeView.tsx:126-128, StairEditorPanel.tsx:182), so both floors show and the upper slab hides the lower room.
  - The frame snaps instantly to a fixed iso view (HomeDollhouse.tsx:178-189).
  - Lower and upper rooms are not highlighted.
  - Pan is off; `minDistance = 0.4 × radius`.

## Scope

### h1 — scene-engine and schema (pure)

1. **Wall contact** (new `stairWalls.ts`).
   - Signature: `stairWallContact(layout, params, walls)`.
   - `walls` are the inner wall faces of the placed spaces on the stair's lower level (via `spaceToHome`) and on any level strictly between lower and upper.
   - Sample the outer side of each flight, the winder outer chain (`wd.outer`) and the flat landing outline every 5 cm.
   - A sample is "on wall" when:
     - its distance to a wall segment is ≤ 0.05 m;
     - `dot(inwardNormal, outward) < −0.9`.
   - Merge the samples into ranges; ignore gaps < 0.25 m and runs < 0.30 m.
   - Output, per flight, winder or landing: the on-wall ranges.
   - Linear stairs only. Radial stairs return none.
2. **Railings use wall contact** (`stairRailings`). Applies only when the user has not set `wallSide`; an explicit value, `NONE` included, wins.
   - On-wall ranges carry no balusters, glass, bar or newels on that side.
   - They carry a wall handrail (round, 0.9 m, brackets ≤ 1.0 m apart) along the flights and along the winder outer chain. Today the winder chain has no wall path, so this is new.
   - The returned railing metadata reports `autoWall: { left, right }` so the UI can say "duvar algılandı".
3. **Top-end join.**
   - The flight rail chain gets a final segment to the first guard point at `edgeHeight` when the guard starts within 0.30 m (Rev 2 review: 0.15 m missed the flat-landing U; `TOP_JOIN_DISTANCE` and `WELL_TOP_JOIN_DISTANCE` stay equal).
   - The well low wall and its handrail are capped at `upperY + edgeHeight`.
   - The handrail box `extend` is 0 at free ends.
4. **Guard clipped to the upper rooms.** Drop guard sub-segments whose midpoint is outside every upper-level placed polygon, or within `WALL_THICKNESS` of a wall. The current 5 cm rule stays.
5. **Continuous inner handrail.** The well handrail (low wall `handrailOnTop`, or a BALUSTER inner rail) is one chain through the winders or the landing. There is no break at the turn.
   - Implement it if it is missing; verify it with a test if it already exists.
6. **Baluster style.**
   - `StairRailingSchema.style?: 'SQUARE' | 'TURNED'`, default SQUARE, meaningful for BALUSTER only.
   - TURNED is drawn as a lathe profile (bulb plus neck, ≤ 8 segments).
   - The same style applies to the stairwell guard balusters.
   - Newels follow the existing `finial` (BALL).
   - No version bump: the branch is unreleased. The editor's unknown-key check treats `style` as known.
7. **Overlap.**
   - `homeStairs` post-pass: for each stair pair with layouts and vertical ranges overlapping by more than 0.1 m, intersect the footprints, and also B's footprint against A's stairwell opening, using `polygon-clipping`.
   - If the area > 0.001 m², both stairs get `{ code: 'STAIR_OVERLAP', value: area }`.
   - Editor: `stairEditorPlacement` gains `overlapsOther`, computed from the draft against the other STAIR connections.
8. **Floor mismatch.**
   - The level floor reference is the median `elevation` of the other placed spaces on that level that are not STAIR_HALL; if there are none, 0.
   - If `|A.elevation − ref| > 0.25`, warn `STAIR_FLOOR_MISMATCH { value: A.elevation − ref, side: 'lower' }`. Do the same for B, with `side: 'upper'`.
   - Export `levelFloorReference(home, levelId, exceptSpaceId)` for the fix action.
9. **Dollhouse split.**
   - `homeDollhouseStairs` returns `meshLower` (y < upperY − 0.01) and `meshUpper` (the guard and anything at or above upperY − 0.01).
   - The renderer draws `meshUpper` only when the upper level is visible.
10. **Presets.**
    - `ours-1-2` (label "Bizim merdiven 1–2"): U, winders, well INFILL LOW_WALL with handrail on top, inner rail none, outer auto-wall (`wallSide` unset), newel START with BALL, guard on with TURNED balusters.
    - `ours-2-3`: as `ours-1-2` but with well OPEN and inner BALUSTER TURNED.
    - Both keep the user's riser count, height, origin and direction. The existing preset rules apply.

### h2 — web

1. **3B level chips** in the stair editor (StairEditorPanel):
   - "Tümü", plus one chip per level between the stair's lower and upper level.
   - `HomeDollhouse`/`visibleRooms` gain `mode: 'upTo' | 'only'`. A level chip uses `only`; "Tümü" uses `upTo` upper.
   - The default when the editor opens is the lower level `only`, because the stair is placed from below.
   - The home page level tabs get the same `only` toggle as a small "Sadece bu kat" switch, default off.
2. **Camera fly-to.**
   - `Scene.flyTo(frame)`: a 400 ms tween of the camera position and target. It is instant when reduced motion is on.
   - It is used when `frameKey` changes. The reset button stays instant.
   - The frame comes from `stairFocus`, extended: `stairFocus(home, a, b, which: 'pair' | 'lower' | 'upper')`. Choosing a level chip focuses that side; choosing a room in the form focuses it.
3. **Highlight** the lower room (blue) and the upper room (amber) in 3B and on the plan.
4. **Zoom.**
   - `minDistance = 0.15 × radius`.
   - Pan is enabled with screen-space panning, and the target is clamped to the home bounds plus 1 m.
5. **Frozen plan fit while editing.** `HomePlanSvg` gets `fitExtent`; the editor passes the rooms-only bounds of the visible level, excluding stairs and the unplaced strip.
6. **Drag the stair.**
   - On pointer down inside the draft footprint (with a 4 px margin), a stair drag starts instead of the camera drag. Pointer capture is used.
   - Each move dispatches `moveCentreTo(point + grabOffset)`, throttled with rAF.
   - A tap outside the footprint keeps the current "move here" behaviour.
   - Rotate buttons: ↺ / ↻ (90°) are kept, and a "R" key is added.
7. **Sticky plan.** The right column in StairEditorPanel becomes `lg:sticky lg:top-4 lg:self-start lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto`.
8. **Warnings and fixes.**
   - `STAIR_OVERLAP`: "Bu merdiven başka bir merdivenle çakışıyor."
   - `STAIR_FLOOR_MISMATCH`: "Alt oda zeminden 1,00 m aşağıda kayıtlı; merdiven yerin altından başlıyor." The fix button "Zemine hizala" PATCHes the space transform with `elevation = ref` through the existing space transform endpoint, after a confirm.
   - The cards and list count `HomeStair.warnings`, not only `stairWarnings`.
   - "Duvar algılandı: dış tarafa korkuluk yerine duvar tutamağı konuldu" is shown as an info row, not a warning.
9. **Explaining pictures.**
   - Railings section: one labelled SVG plan-and-side diagram of a U stair marking İç korkuluk (boşluk tarafı), Dış korkuluk (oda/duvar tarafı), Duvar tutamağı, Küpeşte, Dikme, Başlangıç direği and Kat boşluğu korkuluğu.
   - Each railing option card shows a small before/after drawing.
   - Well section: the same for Açık / Direk / Alçak duvar / Tam duvar.
   - Diagrams are inline SVG components shared in shape with mobile (drawn twice, web SVG and react-native-svg), with no photos.
   - The "?" help texts are rewritten in plain words (TR/EN).

### h3 — embed protocol and phone

1. **Protocol** host→web `homeStair/view { levelId: string | null, mode: 'upTo' | 'only', focus: 'pair' | 'lower' | 'upper' }`.
   - Zod is used in both protocol copies. The 32 KB limit is unchanged.
   - EmbedHomeView keeps it in state and applies it in editor mode. Defaults are as on web.
2. **Phone 3B.** Native chips row, styled like the existing radios, beside the Plan/3B switch. It sends `homeStair/view`. Choosing a room in the form sends `focus`.
3. **Phone home 3D page.** The embed tabs get the same "Sadece bu kat" option on the web side. No native change.
4. **Frozen fit.** HomeFloorPlan gets a `fitExtent` prop, passed while editing.
5. **Drag.**
   - HomeFloorPlan gets `onStairDrag(point, phase)`, implemented as a `Gesture.Pan().maxPointers(1)` that activates only when the touch starts inside the draft footprint. The hit test runs on the JS thread from the begin event, matching the current tap path.
   - The existing two-finger pan/pinch stays, `Simultaneous` with it.
   - Moves are throttled through rAF to `moveCentreTo`.
   - Taps on the upper view are allowed too, so the user can place from either level. The point is mapped through the same home frame.
6. **Warnings, fixes and pictures:** the same as web h2.8–9, with mobile strings.

## Out of scope

- Re-capturing the stair hall.
- Changing capture elevation logic (that is the LV track: flag to the LV owner).
- Balanced winders.
- Stepped skirting.
- Handrail profiles beyond round.

## Tests (minimum)

- **scene-engine:**
  - wall contact on a U stair in a room whose two outer sides touch walls, and on a free-standing stair (none), with the perpendicular-wall rejection;
  - railings honour auto-wall and explicit `wallSide` NONE;
  - top join point and well cap height;
  - guard clipped outside the upper polygon;
  - overlap: same level, stacked levels, stair in another's opening, and no false positive for touching edges;
  - floor mismatch on the "Evim"-shaped fixture (−1.0 vs ≈0);
  - mesh split;
  - turned baluster segment count;
  - presets.
- **web:**
  - level chips change visible rooms;
  - fly-to called on focus change;
  - sticky classes;
  - drag dispatches `moveCentreTo` with the grab offset;
  - frozen fit (the plan transform is unchanged after a move);
  - warnings and "Zemine hizala" PATCH;
  - diagram labels in TR/EN.
- **mobile:**
  - `homeStair/view` sent on chip change;
  - drag gesture enabled only inside the footprint;
  - `fitExtent` respected;
  - warnings and the fix.
- **protocol:** schema tests for both copies.

## Rev 2 — architect review (2026-11-09). These rules override rev 1 where they differ.

**Overlap (h1.7)**
- Compare footprint ∩ footprint only for pairs whose vertical ranges overlap by more than 0.1 m.
- Also flag a direct hit when two stairs share a lower or an upper space.
- Test only B's floor-level parts against A's stairwell opening, never the whole footprint. These parts are B's bottom landing polygon and its first tread.
- Wrap polygon-clipping in the same grid retry that `stairwell.ts` uses.
- Required test: two stacked identical U stairs (L0→L1 and L1→L2) give no warning.

**Schema (h1.6)**
- Stairs are not on `main` or live; the branch is unpushed. So no version bump.
- Extend `newerVersion()` (stairEditor.ts) to check for unknown keys inside `railings`, `railings.inner/outer` and the new `railings.guard`. An unknown key there means NEWER_VERSION, which is read-only, not INVALID.
- Update `STAIR_RAILING_DEFAULT` and the normalized types.

**Guard style and auto-wall precedence (h1.2, h1.10)**
- New `railings.guard?: { style?: 'SQUARE' | 'TURNED' }` sets the stairwell guard style. It is independent of `outer`. If it is absent, the current behaviour stays.
- Auto-wall applies only when the raw `params.wallSide === undefined` AND the raw `railings.wallHandrail === undefined`.
- On auto-wall ranges, side railings (any kind) and newels are suppressed, and a wall handrail is drawn.
- Explicit `wallSide`/`wallHandrail` keep today's behaviour.
- Presets:
  - Presets omit `wallHandrail` when `wallSide` is unset.
  - `ours-1-2` is a variant of `u-winders-lowwall`: it adds `guard.style` TURNED and newel BALL, and removes the explicit wall fields.
  - `ours-2-3`: well OPEN, inner BALUSTER TURNED, guard TURNED.
  - `winderCount` is never hard-coded; the user's value is kept.

**Wall contact (h1.1)**
- Tolerance: 0.09 m.
- Inward normals come from the signed area, so both CW and CCW polygons work. Test both.
- Exclude wall ranges that overlap the room's `openings` / `structureOpenings` (doors). Test with a door in the wall.
- The outer side is derived from `leftOf(f)`, `f.perp` and `turn`, as `stairRailings` does today.

**Top end (h1.3)**
- Where a guard starts within 0.30 m, the flight rail rises to `edgeHeight` over a 0.25 m gooseneck that ends at the guard's first point.
- Where there is no guard, a newel goes at the free end. No regulatory claim is made.
- The well low wall (and its handrail) is extended to meet the guard height at the top, not cut off.
- `extend` is 0 at free ends.

**Guard clip (h1.4)**
- Keep a guard sub-segment if its midpoint is inside, or within 0.12 m of, any placed upper polygon. Boundary counts as inside.
- Then cull segments within 0.08 m of a wall line, replacing the 5 cm rule.
- If the upper room is unplaced, there is no clipping (today's behaviour).

**Mesh split (h1.9)**
- Split by construction, not by triangle height.
- `meshUpper` holds the stairwell guard paths and guard newels.
- Everything else stays in `meshLower`.
- Test: the triangle counts of lower and upper add up to the original.

**Floor mismatch (h1.8)**
- This is an info-level warning in the "Bilgi" style, not an error.
- Text: "Alt oda katın zemininden 1,00 m aşağıda kayıtlı."
- Add it to `stairEditorWarnings` too.
- "Zemine hizala" uses `PATCH /homes/:id/spaces/:spaceId` (`updateSpace`) with `{elevation, baseUpdatedAt}`.
  - On 409 HOME_CHANGED, refetch and show the message.
  - The confirm text says the whole room moves and is no longer updated by scanning.
  - It lists the other stairs that use this room.
- After aligning, the editor re-runs the riser fit and shows the new riser height. It does not auto-change `riserCount`.

**Focus**
- Keep `stairFocus(input, connection)`.
- Add a sibling `spaceFocus(input, spaceId)` for the lower/upper focus.

**Frozen fit**
- `fitExtent` = the union of the lower and upper level room bounds, plus the footprint at editor open, plus a 1 m margin.
- It is computed once per editor session, and used by both plan views on web and the phone.

**Mobile drag (h3.5)**
- `Gesture.Pan().manualActivation(true)` with `onTouchesDown`.
- The footprint polygon is in a shared value, and the hit test runs on the UI thread. It then calls `activate()` or `fail()`.
- While dragging, the parent scroll is locked through the existing multi-touch callback, generalised.
- A second finger cancels the drag and keeps the last position.
- Drag start pushes one undo entry; moves don't.

**Protocol (h3.1)**
- The host sends `homeStair/view` again after `ready`.
- The page validates `levelId` against the home.
- Add a parity test between the two protocol copies for the `homeStair/*` messages.
- Default view on both web and phone: the lower level, `only`.

**Other UI changes**
- Sticky column: shorten the 3D card to `h-72` on lg, so the plan and the 3D fit.
- Railing labels:
  - for U/L: "İç (boşluk tarafı)" / "Dış (duvar/oda tarafı)";
  - for STRAIGHT: "Sol" / "Sağ".
- Turned balusters: the gap check uses the neck width (`TURNED_NECK_WIDTH`). Add a test.

**Implementation order (no file conflicts within a wave)**
- **Wave 1:**
  - h1a: schema, `newerVersion`, `stairWalls.ts`, `stairRailings.ts`;
  - h2b: `HomePlanSvg` `fitExtent` and drag;
  - h3b: `HomeFloorPlan` `fitExtent` and drag gesture.
- **Wave 2:**
  - h1b: `homeStairs` wiring, overlap, mismatch, `levelFloorReference`, the editor placement and warnings, `spaceFocus`;
  - h1c: dollhouse mesh split and presets;
  - h2a: `HomeDollhouse` and `dollhouseView` (mode, `flyTo`, highlight, zoom/pan).
- **Wave 3:**
  - h2c: the diagrams and the `StairEditorPanel` integration;
  - h3a: both protocol copies and `EmbedHomeView`.
- **Wave 4:** h3c, the mobile `StairEditor` integration and diagrams.

## Rev 3 — after the owner's first look (2026-11-10)

Four follow-up commits on top of Rev 2, each from what the owner saw on the phone and on the web. None changes the stored stair data; there is no version bump.

| Commit | Change |
|---|---|
| `a083cbb7` | **Notes summary row (phone).** A tappable row under the plan/3B preview shows the number of notes and the most important one ("does not fit" and floor mismatch first, then "top outside", overlap, comfort warnings); tapping scrolls to the notes box. "Does not fit", "top outside" and the floor-mismatch note with its "Align to floor" button also show inline under Placement, so they are not hidden below the fold. Files: `apps/mobile/src/capture/StairEditor.tsx`, i18n. |
| `ab5baa68` | **Camera-relative arrows, hold to repeat, embed refetch.** The four placement arrows move the stair the way they point on screen: in 3B the page posts `homeStair/camera` (azimuth, throttled to 100 ms) and `nudgeFor` (`packages/scene-engine/src/screenNudge.ts`) snaps the screen axes to the home axes; on the plan they keep their plan meaning. Holding an arrow repeats every 120 ms (web after 400 ms, phone after 350 ms; `useHoldRepeat` on web). A draft message may carry `homeUpdatedAt`; when it differs from the page's cached home the embed refetches the home once, so "Align to floor" shows in 3B at once. Both protocol copies gain `homeStair/camera` and the optional `homeUpdatedAt`. |
| `db973ea9` | **`RAILING_IN_WALL` and "Detect walls automatically".** New warning when a side railing, baluster or newel stands more than 3 cm outside every room polygon of the stair's lower level, sampled every 5 cm (`stairRailingWall.ts`, wired in `homeStairs` and `stairEditorWarnings`). New reducer action `useAutoWall` drops `wallSide` and `railings.wallHandrail` so the automatic wall detection (h1.1/h1.2) takes over; one undo entry; not offered for spiral and helical stairs. Web and phone each show a "Detect walls automatically" button next to the note, only while the stair has an explicit `wallSide` or `wallHandrail`. |
| `db37bec8` | **Wall-aligned plan and 3B drag.** `homeViewAngle` (`packages/scene-engine/src/homeView.ts`) finds the dominant wall direction of the placed rooms (edge angles weighted by length, ignored under 1 degree). The home plans (web `HomePlanSvg`, phone `HomeFloorPlan`), the stair editor plans and the default 3B camera turn by that angle, and the arrows follow the wall axes. The stair can be dragged in 3B: a press on the draft stair's mesh pauses the orbit controls, the pointer is raycast onto the plane at the stair's lower floor, and the page posts `homeStair/drag` (`start`, `move` once per frame, `end`, `cancel`); the phone editor applies it like the plan drag. |

## Device test (E25) — pending

Owner phone and web test, numbered E25 in this window's test page. (The P3-6g section of `P3-6-stairs.md` uses the same label for the edit-by-seeing check; the repo records no result for either.) Run it on "Evim".

1. Open a stair. A note row appears under the plan/3B preview with a count and the main note; tapping it scrolls to the notes.
2. Open Placement. Turn the 3B view around the home, then press the arrows: the stair moves the way each arrow points on screen. Hold an arrow: it repeats.
3. In Placement, "Align to floor" (when the floor-mismatch note shows) updates 3B without leaving the editor.
4. Pick a stair with an explicit wall setting whose railing runs into a wall: the "railing runs into or behind a wall" note shows. Tap "Detect walls automatically": the note goes and the wall handrail appears; undo brings the old settings back.
5. The home plan and the 3B start view show the walls straight, not slanted.
6. Drag the stair in 3B: it follows the finger and the orbit does not move; a second finger cancels the drag.
7. Repeat steps 2 and 6 on the web editor.

