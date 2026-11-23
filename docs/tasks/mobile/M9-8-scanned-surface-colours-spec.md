# M9-8 Scanned surface colours in the editor (plan package N3)

Status: rev 2 (2026-11-23). Rev 2 applies the architect review (verdict "not ready as written": H1–H2, M1–M6, L1–L3) and
narrows the package. Plan: `M9-NEXT-plan-2026-11-21.md` N3. Owner questions in `M9-SAHIP-NOTLARI.md` (2, 10, 11, and
the new 13 (scope)).

**Summary.** The phone already samples a floor, a ceiling and a per-wall colour. The API stores them as `room.surfaceColors`,
and nothing in the editor reads them. Rev 2 splits the work:
- **M9-8a (build now, owner-free):** a pure scene-engine helper that corrects and classifies the samples, with the spike
  rooms as fixtures. The N4 replay uses it to report colour coverage.
- **M9-8b (slim, later):** walls only, applied inside the existing CV2-19 first-open commit, undone by the editor's undo,
  behind its own flag, no chip. Built when a test room with a coloured or accent wall exists (owner question 13).
- **Dropped from N3:** the floor (owned by M9-9 "Zemin ne?"), the ceiling, the "Tarama renkleri" chip and its on/off
  state, and changes to existing designs. A one-way "Uygula" for existing designs is a later M9-8c, after the colour
  reference scan (O3).

**Expected outcome (section 9, review M1).** Every stored wall and ceiling is a near-neutral white after correction, and
the CV2-19 default is already white. With rev 2 rules a room changes only when it has an accent wall or every wall is
clearly coloured. A cream or off-white room is indistinguishable from a white room with a camera cast without a reference,
so it stays white in v1. N3 makes **no visible change on the owner's flat**.

## 1. Verified facts (code at 3f25e582; rev 1 was written against 758cc666 and corrected by the review)

| Fact | Where |
|---|---|
| The phone samples per raw wall, floor and ceiling. A value exists only with ≥ 24 accepted samples over ≥ 3 frames; 15 % brightest and darkest dropped; mean in linear RGB; luma 16–245; view angle ≤ 70°. No white balance or exposure compensation: the camera's auto-exposed, auto-white-balanced frame. | `apps/mobile/modules/capabilities/ios/RoomColorMath.swift` |
| Sample counts are not persisted (`applyRoomColors` writes the hex only). | `RoomColorMath.swift:262-280`, DB spike |
| Raw walls map to polygon edges by projected overlap (≤ 10°, ≤ 0.3 m); an edge with a conflicting second wall (overlap ≥ 25 %, ΔE76 > 10) gets no colour. | `apps/mobile/src/capture/colors.ts` `wallEdgeColors`; `normalizeCapture.ts:732-736` |
| The user can turn colours off before saving (`saveColors`). Home capture sends `saveColors: false` (N5a changes that). | `RoomColorsCard.tsx`, `flow.ts:122`, `homeUploader.ts:706` |
| Schema `SurfaceColorsSchema {floor?, ceiling?, walls?: {wallIndex, colorHex}[] ≤ 40}`, wall indices unique and `< floorPolygon.length`. | `packages/scene-schema/src/index.ts:174-178, 521, 536-543` |
| API: colours need CAPTURE consent ≥ v3; a `floorPolygon` PATCH drops wall colours and keeps floor and ceiling. | `rooms.service.ts:347-349, 620-624` |
| Scene defaults: `floor {key:'floor/oak-light'}`, `defaultWall {key:'wall/paint-white'}` (`BUILTIN_WALL_KEY`), `walls: []`, no `ceiling`. `defaultWall` also paints interior walls and columns without a `structureFinishes` entry. | `index.ts:1253-1258`; `scene-engine/src/newRoomDefaults.ts:37` |
| `MaterialRef.colorHex` (`material-color-v1`) cannot be combined with `productId`/`variantId`; renders flat. With `MATERIAL_COLOR_ENABLED` off the API refuses a new or changed `colorHex` (422 `FEATURE_DISABLED`). The web reads `features.materialColor` into `materialColorEnabled`. | `index.ts:676-690`; `apps/api/src/rooms/designs.service.ts:1073-1078`; `editor.store.ts:446-447` |
| CV2-19 first open: `usePlaceProduct.ts` computes `gate = defaults && newRoomDefaultsEligible(...)` and calls `applyNewRoomDefaults` **only when** `wall || floor || spotProduct` (`:150`). The store returns early when it has no wall ref, floor ref or spot item (`editor.store.ts:6732`), else makes **one commit** (`:6721-6742`). The `catch` at `usePlaceProduct.ts:168` swallows every error in the `try`, including ones thrown after the store call. | `usePlaceProduct.ts:146-170`, `editor.store.ts:6721-6742` |
| `restoreBuiltinSurfaces(target, zoneId?)` now also repairs zone finishes and floor-answer members. | `editor.store.ts:6743-6775` |
| **The floor belongs to M9-9.** scene-engine `floorIsDefaultLike` / `floorSlotWritable` (`floorQuestion.ts:59-74`) decide whether "Zemin ne?" may write the floor; a key-only floor other than the built-in counts as the user's pick. The floor tab starts with `FloorQuestionRow` (`StyleSheets.tsx:231`). 9d writes a `floorq-kitchen` floor zone and uses `amendLast` (`editor.store.ts:5178`). `floorQuestion.ts:6` cites this spec's spike. | `packages/scene-engine/src/floorQuestion.ts` |
| Home rooms open `/editor/:id` **without** `newRoom=1`, so CV2-19 and any N3 first-open step never run for them. | `apps/mobile/src/homeDesigns/HomeDesignsCard.tsx:66-69` |
| `VITE_ROOM_MATCH` is a production build argument, not a test-only switch. | `infra/docker/web.Dockerfile:22-23` |
| Match AUTO: `isFreshDesign` reads items, lighting and capturedEdits only; `runAutoApply` re-checks the scene after the fetch and after the claim, so a surface commit landing mid-run only makes AUTO skip that round. | `match/matchPlan.ts:39-44`, `match/useMatchProposal.ts:51,63` |
| Colour maths in scene-engine: `hexToLab`, `ciede2000`, `deltaE2000`, `nearestPaintProduct`. `nearestBuiltinKey(hex, target)` lives in apps/web `materials.ts:571`. Built-in wall paints: white, cream, beige, sand, greige, light-grey, … 22 keys. | `packages/scene-engine/src/paintMatch.ts`; `materials.ts` |
| Nothing in `apps/web/src` or `packages/scene-engine/src` reads `surfaceColors`. | `git grep surfaceColors` |
| Playwright: `playwright.match.config.ts` `testMatch` holds review and phone only; `playwright.floor.config.ts` also uses port 5674. | `apps/web/playwright.*.config.ts` |

## 2. Data path

```
room.surfaceColors (raw sRGB hex, per polygon edge / floor / ceiling)
  └─ scene-engine  scanSurfaceColours(room, rules = SCAN_COLOUR_RULES)          M9-8a, pure
       → ScanSurfaceResult { rulesVersion, gain, wbStrength, walls: {wallIndex, hex, lab, cls, lengthM}[],
                             dominant?: {hex, cls}, accents: wallIndex[], floor?, ceiling?, skipped: reason[] }
  └─ scene-engine  wallIsDefaultLike(ref)                                        M9-8a, pure
  └─ apps/web      scanWallTargets(result, { materialColor })                    M9-8b, scene-free
       → { defaultWall?: MaterialRef, walls: WallFinish[] }
  └─ editor.store  applyNewRoomDefaults({ …, scan })                             M9-8b, the CV2-19 commit
```

The helper returns corrected colours and classes, never a library key. `floor` and `ceiling` are still classified and
reported (for N4 coverage and for M9-9), but no N3 part writes them. The mapper is scene-free (review H1): which slots
may be written is a separate predicate, so the result does not change after it is applied.

### 2.1 Validation inside the helper

- `skipped: ['geometry']` when `room.walls` exists and `room.walls.length !== floorPolygon.length`.
- Ignore duplicate or out-of-range `wallIndex` entries (`skipped: ['wallIndex']`).
- The plan is computed and applied against the room the editor has loaded; no id mapping. If `roomSavePending`, the step
  is skipped. Design-layer walls and interior structures are not sampled and follow `defaultWall`.

## 3. Colour correction (rules v2, constants in `SCAN_COLOUR_RULES`, `rulesVersion = 2`)

Runs in linear RGB, which is what the sampler averaged in.

1. **Anchor.** The neutrality test uses raw chromaticity, not raw C* (review M1: raw C* scales with exposure, so one
   paint could flip between rule branches from scan to scan). Let `n = C*ab / L*` of each raw wall colour. The anchor is
   the wall with the highest luminance Y among walls with `n < N_NEUTRAL = 0.15`; if none, among all walls. The spike's
   walls have n ≤ 0.14.
2. **Neutral weight.** `w = clamp((N_COLOUR − n_anchor) / (N_COLOUR − N_NEUTRAL), 0, 1)` with `N_COLOUR = 0.25`. `w` = 1
   for a clearly neutral anchor, 0 for a clearly coloured one, linear between. This replaces rev 1's hard switch at C* 10
   for both the gain cap and the white balance.
3. **Exposure gain.** `gain = clamp(Y_target / Y_anchor, 1, gainMax)`, `Y_target = 0.80` (L* ≈ 92),
   `gainMax = 1.3 + w × (2.5 − 1.3)`. Same gain for every surface of the room.
4. **White balance.** `k_c = (Y_anchor / anchor_c)^(0.7 × w)`. A neutral anchor loses 70 % of its cast; a coloured
   anchor keeps its colour (all-sage simulation: no balance, `colour`).
5. **Desaturate and clamp.** In CIELAB, `C* ×= 0.85`, L* and hue kept, L* clamped to [20, 95]. Not
   `desaturateCapturedColour` (that lerps to #808080 and darkens whites).
6. **Classes by corrected chroma:** `white` C* < 6, `tinted` 6 ≤ C* < 12, `colour` C* ≥ 12. Lightness is not a criterion
   (a dim white room stays white; a charcoal paint is not recognised in v1).
7. **Floor and ceiling** are classified with the same gain and balance and reported only.

Every constant change bumps `rulesVersion`. The spike table (section 9) holds rev 1 numbers; 8a recomputes the fixtures
under rev 2 and records the new values in the test file. Required outcome on all 7 spike rooms: dominant `white`, no
accent, no wall target (a scaling estimate: raw C* ≤ 8.6 becomes ≤ ~10 after gain and ×0.85, below `colour`).

## 4. What v1 writes (walls only)

| Case | Result |
|---|---|
| Dominant `white` | no change |
| Dominant `tinted` | **no change in v1** (review M2: at L* 85–90 cool and pink tints land on `wall/paint-light-grey` at ΔE00 6–13, a white room painted grey; near L* 90 the nearest is often `paint-white`, which only drops the priced product). Reported in the result for N4 and O3. |
| Dominant `colour` (every coloured wall is `colour`, so the anchor itself is coloured) | `defaultWall` = flag on: `{key: nearestBuiltinKey(hex,'WALL'), colorHex: hex}`; flag off: `{key}` only, and only when the nearest key is within ΔE00 ≤ 8 and is not `BUILTIN_WALL_KEY` |
| Accent wall `i`: `colour`, ΔE00 > 10 from the dominant, edge ≥ 1.0 m | `walls[] {wallIndex: i, material}` as above |
| Floor, ceiling | never (floor: M9-9; ceiling: lit from below, no reliable signal) |

- **The dominant wall is the anchor** (brightest near-neutral wall), not a median: neutral walls of one room spread L*
  66–92 after correction from lighting alone, and a median turns two of the spike rooms `tinted`/light grey.
- The dominant wall is applied only when coloured edges cover ≥ 50 % of the perimeter length (`skipped: ['wallCoverage']`).
  Accents need no coverage threshold.
- **Mixed rooms (review L3):** three sage walls and one white wall give a white `defaultWall` with three sage accents;
  interior walls and columns stay white. Accepted for v1.
- **Trade-off:** a changed wall loses the CV2-19 paint product (no price, no "buy"). `FreeColorField` "Yakın boya: …"
  (`nearestPaintProduct`) offers the nearest catalogue paint.

## 5. When it applies (M9-8b)

### 5.1 Seam: the CV2-19 first-open commit (review H2)

- Compute `scan = scanWallTargets(scanSurfaceColours(room), {materialColor})` once, inside the CV2-19 block, from the
  store's room, only when `gate` passes and `VITE_SCAN_COLOURS=1`.
- Call condition: `gate && (wall || floor || spotProduct || scanHasTargets)`. The store's early return
  (`editor.store.ts:6732`) also passes when scan targets exist, so colours do not depend on the default products being
  usable.
- Inside the one existing commit: a wall slot with a scan target takes it **instead of** the default product; every other
  slot takes the default product as today. One undo step reverts defaults and colours together.
- **Fetch failure:** the `catch` calls the step with `{wall: null, floor: null, spots: null, scan}` only when no
  `applyNewRoomDefaults` call has happened yet in this run (a local `applied` flag) **and** `live() &&
  newRoomDefaultsEligible(store, designId)` still hold. This prevents a double apply when an error is thrown after the
  store call.
- **Never overwrite:** a slot is written only when `wallIsDefaultLike(ref)` (new scene-engine predicate next to
  `floorIsDefaultLike`, review M6): `colorHex` and `variantId` undefined, key `BUILTIN_WALL_KEY`, `productId` undefined
  or `DEFAULT_WALL_SURFACE_PRODUCT_ID`; for an accent additionally no existing `walls[]` entry for that index. A design
  zone or structure finish is never touched.
- Idempotence: the CV2-19 gate (version 1) stops a second run; a reload before the first save re-runs the same
  deterministic plan.
- **Why not match AUTO:** it arrives late, needs crops and a READY run, never comes for many rooms, and its "Geri al"
  would mix two decisions. No conflict either way (section 1, last match row).
- What the user sees: the room opens with the scanned wall colours. No chip, no banner, no toast in v1 (owner questions
  2 and 11 are answered by this scope unless the owner says otherwise). Undo is the editor's undo.

### 5.2 9d kitchen stepper (review L2, existing race made worse)

The CV2-19 commit is async and can land between a kitchen floor answer and its stepper step; the step's `amendLast`
would then join the defaults+scan commit, and one "Geri al" would revert the colours with the step. 8b ends the kitchen
result line (so the next step cannot amend) on any commit that is not part of the kitchen answer, with a store test.

### 5.3 Not in v1

- Existing designs (version ≥ 2), duplicates and share copies: no change. M9-8c (later) may add a one-way "Uygula" with
  undo; no on/off toggle (review H1, M5: a derived "Açık" state hides itself once applied, and turning off could add a
  product the design never had).
- Home rooms: never opened with `newRoom=1`, so no automatic path. They gain colours in the editor only with 8c.
  N5a still stores colours for them (useful for N4 and 8c).
- Template and configurator rooms: no `surfaceColors`, nothing happens.
- Share view renders stored refs as they are; a `colorHex` design cannot be share-copied while `MATERIAL_COLOR_ENABLED`
  is off (`sharing.service.ts:262`, existing behaviour).

## 6. Gating (review M4)

- Own web build flag `VITE_SCAN_COLOURS` (default off, absent from production build args), not `VITE_ROOM_MATCH`, which
  is a production build argument.
- `colorHex` only while `features.materialColor` is true (an old server without the field counts as off); otherwise
  key-only under the ΔE00 ≤ 8 rule of section 4, so the save never meets a 422.
- API, mobile and schema: no change.

## 7. Tests

- **8a, `packages/scene-engine/src/scanSurfaceColours.test.ts`:**
  - the 7 spike rooms: dominant `white`, no accent, no target, floor/ceiling reported; gain and `w` recorded;
  - all-sage (#7d8a6e ×4): `w` = 0, gain ≤ 1.3, no balance, dominant `colour`;
  - dim white (#68685f–#707069): `w` = 1, gain 2.5, dominant `white`;
  - cream (#a59878–#aa9c80): recorded class, and a note that v1 does not write `tinted`;
  - a raw cream that reads neutral (n < 0.15): comes out `white`, documenting the v1 limit;
  - **continuity:** one paint at three exposures (gain 1.0 / 1.6 / 2.5 equivalents) gives the same class (review M1);
  - accent `colour` wall over neutral walls; an accent under 1.0 m is ignored;
  - coverage < 50 %; duplicate/out-of-range `wallIndex`; walls/polygon mismatch; no `surfaceColors`; determinism; clamps;
  - `wallIsDefaultLike`: built-in, CV2-19 product, `variantId`, `colorHex`, other key, other product.
- **8b, web:** `scanWallTargets` per class × flag (incl. the ΔE00 ≤ 8 key-only rule and never `BUILTIN_WALL_KEY`);
  store: one commit with defaults + scan, one undo reverts all; scan-only when the default products are unusable;
  fetch failure applies once, and not at all after the gate is gone or the editor is not live; an error after the store
  call does not apply twice; never on a user/template/product/colour/per-wall/zone slot; `roomSavePending` skips;
  kitchen stepper does not amend into the defaults commit; `VITE_SCAN_COLOURS` off → nothing.
- **8b, Playwright:** own `apps/web/playwright.scan.config.ts` on 5674 with mocked routes (serial with the floor and
  match configs, same port), desktop and phone: a fresh design of an accent room shows the accent and undo restores it;
  a spike-like white room shows the default products; flag off → nothing.
- Checks: `pnpm -C packages/scene-engine test`, `pnpm -C apps/web test`, typecheck, lint, the Playwright run. No DB
  writes.

## 8. Implementation parts

1. **M9-8a (now).** `scanSurfaceColours`, `SCAN_COLOUR_RULES`, `wallIsDefaultLike`, fixtures, exported from scene-engine.
   N4's replay may call it for coverage. Reviewers: code.
2. **M9-8b (after a coloured/accent test room exists, owner question 13).** `scanWallTargets`, the CV2-19 seam and
   catch fix, the 9d amend fix, `VITE_SCAN_COLOURS`, tests. Reviewers: code, web/editor, interior architect (key choice),
   privacy (one line: derived colours copy consented capture data into a design; a room delete cascades to its designs).
3. **M9-8c (after the colour reference scan, O3).** One-way "Uygula" for existing designs and home rooms; revisit
   `tinted`.

## 9. Spike (local `keyif_m9`, read-only SELECT, 2026-11-21; rev 1 rules)

Population: every capture room with colours, excluding 4 test fixtures: 6 single-room scans of 2026-11-16 on the test
account "M9 Detector Test" and 1 scan of 2026-11-07 on the owner's account. No kitchen-only scan ("Salon 1"/"salon 2" hold
the open-plan kitchen). The three "Taranan oda" rooms (ceilings 4.65 / 5.35 / 3.48 m, stairs) are most likely stairwells
(inferred). Sample counts are not stored.

Raw values, then the values after the rev 1 correction (exposure + 0.7 white balance, L* / C*ab, D65):

| Room | Edges / walls coloured | Floor raw → corrected | Ceiling raw → corrected | Walls raw | Walls corrected | Gain |
|---|---|---|---|---|---|---|
| Salon 1 (16.11) | 8 / 5 | #928a7b L58 C9.1 → L81 C7.7 | #9f9c94 L64 C4.6 → L89 C2.3 | L61–66 C2.2–8.6 h84–110 | L85–92 C0.4–7.0 | 2.25 |
| salon 2 (16.11) | 8 / 5 | #8e8474 L56 C10.0 → L74 C7.9 | #96948a L61 C5.7 → L81 C2.5 | L58–69 C3.8–7.8 h93–110 | L77–92 C0.0–4.8 | 2.01 |
| ulas oda 1, bedroom (16.11) | 4 / 4 | #958e82 L59 C7.3 → L68 C5.6 | #a1a09b L66 C2.8 → L76 C0.9 | L58–80 C3.2–8.3 h79–110 | L66–92 C0.9–6.3 | 1.41 |
| Taranan oda, stairwell (16.11) | 8 / 5 | none | #8a8a85 L57 C2.8 → L77 C1.9 | L53–69 C4.0–7.0 h90–115 | L72–92 C1.0–2.3 | 2.03 |
| Taranan oda, stairwell (16.11) | 6 / 4 | #8d8980 L57 C5.4 → L73 C2.9 | #80807a L53 C3.5 → L68 C1.3 | L60–73 C4.5–5.6 h95–110 | L76–92 C1.4–3.1 | 1.80 |
| Taranan oda, stairwell (16.11) | 4 / 2 | none | none | L57–69 C4.4–5.3 h96–110 | L76–92 C1.4–3.0 | 2.03 |
| Scanned room (owner, 07.11) | 8 / 6 | #8a8784 L56 C2.1 → L72 C2.2 | #a8a8a1 L69 C3.8 → L87 C0.2 | L54–72 C5.0–6.0 h92–110 | L69–92 C1.3–2.6 | 1.81 |

Reference: `floor/oak-light` #d9b98a is L77 C28.5 h80; `floor/white-tile` #e9e6e0 L91 C3.3; a white wall L ≈ 92–100.

- **Walls:** raw L 53–80, near-neutral, one consistent green-yellow cast (h 79–115, C ≤ 8.6): white or off-white walls
  under auto-exposure. Corrected, every dominant wall is `white`; no wall reaches `colour`.
- **Ceilings:** darker than the walls in 5 of 6; corrected L68–89, C ≤ 2.5.
- **Floors:** salon C 7.7–7.9 corrected against 28.5 for oak; nearest built-ins `carpet-beige` / `concrete`. The owner's
  truth is parquet in the salon and cream ceramic in the kitchen. Not usable; M9-9 asks the user instead.
- **Coverage** (plan measure 4): floor 5/7 rooms, ceiling 6/7, walls 31/46 edges (67 %), wall coverage ≥ 50 % of edges
  in 7/7 rooms (edge counts; the helper weights by length).
- No ΔE check against the owner's photos (no reference colours; images out of scope). See O3.
- **The correction is an unvalidated heuristic** (review M1): a neutral anchor is corrected to white by construction, so
  a cream room cannot be told from a white room with a cast. v1 only acts on accents and all-coloured rooms.

## 10. Open questions for the owner

- **13 (new). Scope.** (a) Build only 8a now; build 8b when a room with a coloured or accent wall has been scanned.
  (b) Build 8a and the slim 8b now (no visible effect on the owner's flat, tested on synthetic rooms only).
  **Recommended: (a).**
- **2 / 11.** Rev 2 answers them by scope: automatic in the first-open commit with editor undo, no chip, no toast. The
  owner may still overrule.
- **O3 / 10. Reference.** One scan with a white A4 sheet on a wall marked with the colour mark, plus the paint code of
  one wall. Unblocks `tinted` and 8c.
- **O4 (schema owner).** Moot in v1: there is no chip state to store.
- **O5 / 9. Floor.** Moved to M9-9 ("Zemin ne?").

## 11. What contradicts or reshapes the plan

1. N3 alone will not move "Bu benim odam mı?" on the owner's flat; only accent and fully coloured rooms change.
2. The floor gap is handled by M9-9 (ask the user), not by colour. Longer-term candidates stay: per-zone floor sampling,
   storing `accepted`/`frames` and ARKit `lightEstimate` next to each colour, a floor-material class from the detector.
3. Measure of done 4 ("scanned surface colours in 100 % of single-room scans") cannot be met as written. Suggested:
   "every single-room scan with colours gets a correction result (8a, N4 replay); 0 user finishes overwritten (8b)".
4. The seam is the CV2-19 first-open commit, not the match AUTO commit.
5. Gating is its own flag `VITE_SCAN_COLOURS`; `material-color-v1` is needed only for `colour` surfaces.
