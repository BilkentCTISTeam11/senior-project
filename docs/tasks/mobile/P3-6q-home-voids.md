# P3-6q — Home voids: double-height spaces and galleries (spec)

Status: spec **rev 3, 2026-12-24** (§17, nearly equal edges); rev 2, 2026-11-15: architect-reviewed against the code; §16 holds the build decisions and wins over the rev 1 text wherever they differ. Part of [P3-6-stairs.md](P3-6-stairs.md) (the "Not built" item: P3-0 §3 `HomeVoid`,
P3-6 §d1/D4) and vision §3.3 ([P3-00-vision.md](P3-00-vision.md): "vertical voids are first-class", linked to the space or stair that
causes them). Not started. Scene-engine first; API only in the last milestone. Paths below are in `packages/scene-engine/src`
unless noted.

## 1. Problem

A living room with a 5.6 m ceiling under a 2.8 m storey spacing is a double-height space. The home model has no word for
"the upper level has no floor over this room". Today the 3D and plan views draw the right picture by accident in some cases
and the wrong one in others. A stair hole exists (P3-6g/h); a gallery hole does not. This spec adds the missing concept and
keeps everything the stair already does.

## 2. What exists today (verified in code)

**Data**
- `RoomDocument.ceilingHeight` is a per-room number, `z.number().positive().max(10)`
  (`packages/scene-schema/src/index.ts:346`). Nothing ties it to the level spacing. A `HomeSpace` has `levelId`, `elevation`
  (space floor relative to the level) and a placement; `HomeLevel` has `sortOrder` and a nominal `elevation`
  (`apps/api/prisma/schema.prisma:1510`). There is no storey-height field (P3-8a §7: "Storey height is not stored").
- Capture: `captureChecks.ts:198-201` rule `CEILING_HEIGHT` asks (`ASK`) when a scanned height is outside 2.3-4 m
  (`ceilingMin` / `ceilingMax`, `:18-19`). So a scanned 5.6 m gallery raises a question and is then stored as is.

**Double-height room (no stair)**
- `homeDollhouseRooms` extrudes every placed room full height, `y = level.elevation + space.elevation`, height
  `ceilingHeight` (`homeDollhouse.ts:131-232`). Rooms have no ceilings; the room above is a separate room at its own level
  elevation. Nothing cuts anything for a tall room.
- `homeShellMeshes` (`homeShell.ts:379`) already knows "tall" rooms: rooms whose top is above the next level's floor
  (`TALL_MARGIN = 0.05`, `:48`) are **subtracted from the lower level's terrace cap** (`:456-459`, `capRegion`), so the cap
  does not close over them; the cap also falls back to a flat roof at the highest ceiling when most of the level is not
  low (`:444-451`). `P3-3e-home-overview.md:134,160` records both rules.
- If the upper level has **no room over the tall room**, there is simply no floor there: the picture is a hole, but with no
  guard rail, no plan mark, no label, no area line. If an upper room **overlaps** the tall room's footprint, the two meshes
  interpenetrate: the upper floor slab cuts through the tall room's volume, and no warning fires (`overlaps` in
  `homePlan.ts:91` is evaluated per level, `:241-249`).

**Stair-driven stairwell (built)**
- `stairwellOpening(layout, upperY, opts)` (`stairwell.ts:117`) returns home-frame rings (`STAIRWELL_SLAB` 0.20,
  `STAIRWELL_HEADROOM` 2.1, `STAIRWELL_MARGIN` 0.05). `HomeStair` carries `stairwell`, `upperLevelId`, `upperY` and `well`
  (`homeStairs.ts:24-45,175`).
- `stairwellRingsFor(space, floorY, stairs)` (`roomStairwell.ts:35`) turns the rings into a room's frame for the dollhouse
  and the single-room view (`roomStairView.ts`); `applyStairwellCut` (`:66`) / `cutRoomFloor` (`stairwell.ts:435`) replace
  `floor`, `floorBottom`, `raisedTops`, `raisedRisers` and add `floorHoleSides`; `cutCeilingForStairwell` (`:153`) cuts the
  ceiling below. `homeDollhouse.ts:316-340` (`cutStairwells`) is the single call site for the home.
- The shell subtracts stair rings from the cap (`homeShell.ts:457-459`, `levelCrosses`, `:572`).
- Guard: `stairRailings.ts` builds a **stairwell guard** along the opening's edges at the upper floor (`guardRuns`, `:810`),
  minus the top edge and the stretches along upper walls, clipped to `upperPolygons`; `GUARD_*` constants `:61-65`. Style from
  `StairParams.railings.guard`.
- Plan: `planStairsFor` / `PlanStairWell` (`homeStairs.ts:247,345`) feed `HomePlanSvg.tsx:160` (web) and
  `HomeFloorPlan.tsx:117` (mobile): the opening is a thin outline on the upper level.
- Not built: a void with no stair behind it; a guard without a stair; any persisted or manual void; any area line for a void.

**Out of scope here (LV team, not duplicated):** raised areas and ceiling areas inside one room (LV-4m
[LV-4m-raised-side.md](LV-4m-raised-side.md), LV-5c/5e sloped and stepped ceilings, `ceilingAreas.ts`, `ceilingHoles.ts` for
recessed lights). This spec only reads `ceilingHeight` and the room polygon.

## 3. Options

| | A. Derive only (no table) | B. `HomeVoid` table (P3-0 §3 as written) | C. Derive + small table for overrides |
| --- | --- | --- | --- |
| Source of truth | rooms + stairs | rows | rooms + stairs, plus rows for manual voids and suppressions |
| Migration | none | yes, new table, API, client regen | yes, but late (M4) |
| Manual void (a slab opening the data cannot imply) | impossible | yes | yes |
| Stale data | none (always recomputed) | yes: row survives a deleted room unless FK cascades | only for the few manual rows |
| Works offline on the phone | yes | needs sync | derived part yes |
| Cost now | low | high | low now, medium later |

**Recommendation: C.** Ship derived voids first (M1-M3, zero schema change, same shape as the stairwell which was
deliberately "no new table", P3-6 D1). A table appears only when the owner needs a void the data cannot imply (M4), and then
holds just the manual ones. This revises P3-0 §3's "separate `HomeVoid` table in P3-6": the revision is the sequencing, not
the idea. Trade-off named: derived voids cannot be edited without the table, so M1-M3 cannot fix a wrong guess except by
fixing the room data.

## 4. Model

```ts
// scene-engine/src/homeVoids.ts (pure; no framework, no API types)
type HomeVoidCause =
  | { kind: 'SPACE'; spaceId: string }        // a tall room
  | { kind: 'STAIR'; connectionId: string }   // the stairwell (existing stairwellOpening)
  | { kind: 'MANUAL'; voidId: string };       // M4 table row
interface HomeVoid {
  id: string;               // stable: `${kind}:${causeId}:${upperLevelId}`
  levelId: string;          // the UPPER level whose floor has the hole
  lowerLevelId: string;
  rings: Vec2[][];          // home frame, CCW, [x, z] metres (CON-07), holes dropped
  cause: HomeVoidCause;
  clearTopY: number;        // absolute y of the highest ceiling the void opens to
  edgesNeedingGuard: ...    // computed on demand, see 6
}
export function homeVoids(input: DollhouseInput, stairs: readonly HomeStair[], manual?: readonly ManualVoid[]): HomeVoid[];
```

The home frame and `spaceToHome` (`scene-schema/src/home.ts`) are reused. Stair voids wrap `HomeStair.stairwell`, so there is
one function every consumer calls and the stair code is not re-implemented.

## 5. Derivation rules

For each placed, non-outdoor, drawable space R on level L (use `isDollhouseDrawable`, `homeDollhouse.ts:122`, and
`roomInfo`, `homeShell.ts:84`):
1. `top(R) = level.elevation + R.elevation + R.ceilingHeight` (`roomInfo.top`). The next level N is chosen as in the shell:
   lowest level with a shell whose `floorY > floorY(L) + 0.05` (`homeShell.ts:431-433`).
2. R is **tall** when `top(R) > N.floorY + TALL_MARGIN` (same constant as `:48`, imported, not copied).
3. The void on N for cause R is the **R footprint in the home frame minus the union of N's indoor room polygons** that do not
   need cutting, i.e. the part where N has no floor, plus, for N rooms that overlap R's footprint, the overlap itself
   (these rooms are cut like a stairwell: `rings` are handed to `applyStairwellCut`). Which of the two applies is decided
   per N room: **overlap area > `STAIRWELL_OVERLAP_MIN_AREA`** (`stairwell.ts:30`) means cut; otherwise it is just no floor.
4. A void whose ring lies wholly outside N's outline (the tall room sticks out of the upper level, a split level) is
   dropped: nothing above it to guard. No N level at all (top storey): no void (it is a normal roof).
5. A tall room taller than **two** storeys (`top(R) > N2.floorY`) produces one void per crossed level, via `levelCrosses`
   (`homeShell.ts:572`).
6. STAIR: for each `HomeStair` with `layout`, `params`, `upperLevelId`, one void whose rings are `stair.stairwell`
   (existing semantics, `STAIRWELL_HEADROOM` 2.1 m). If a stair void and a space void overlap (a stair inside a
   double-height hall), they are merged (union by `polygon-clipping`, already used in `roomStairwell.ts:1`) and
   `cause` is the first by `id` order, the other kept in `also[]`.
7. Rings under a minimum area (proposal 0.5 m²; the shell uses 2 m² for its own hole filter, `SHELL_MIN_HOLE_AREA`, a
   different purpose) are dropped with a dev warning.
8. Failure of any clipping step returns no void for that cause and `stairwellWarn`s (the file's existing fallback style);
   views draw as today.

Heights are never "corrected": if `ceilingHeight` is wrong (capture noise), the void follows it. A tall room that is
**barely** tall (`top - N.floorY` < 0.3 m: a 3.1 m room on a 2.8 m spacing) gets no void but an INFO warning
`VOID_NEAR_STOREY` ("tavan bir sonraki katın zeminini 0.2 m geçiyor"), to avoid holes from rounding.

## 6. Rendering

- **Dollhouse / 3B:** `cutStairwells` (`homeDollhouse.ts:316`) switches from `stairwellRingsFor` to a `voidRingsFor(space,
  floorY, voids)` with the same signature; stair rings are included, so existing tests (`homeDollhouse.test.ts`) must stay
  byte-identical when no space void exists (Rooms not touched keep their meshes, P3-6 D2). The tall room's own walls are not
  cut (they continue up through the void, wall height = `ceilingHeight`, as today).
- **Overview (home shell):** the cap already excludes tall rooms (`homeShell.ts:456`); change `rings` at `:457-459` to read
  the void list so manual voids behave the same. The **upper** level's slab edge facing the void gets a thin edge band
  (`floorHoleSides`, already produced by `cutRoomFloor`).
- **Guard rail on the upper level:** a void with `cause.kind !== 'STAIR'` has no stair railing parameters. Add a small
  `voidGuard(rings, upperPolygons, walls, style)` that reuses `guardRuns` (`stairRailings.ts:810`) and the existing rail builders;
  style default `BAR`. Height is an open point (Q2): the stair uses `edgeHeight` (default `WALL_HANDRAIL_HEIGHT` 0.9 m); a
  gallery drop is larger, so the proposed default is 1.00 m, to be confirmed against the Turkish rules by the architect
  pass, editable like `edgeHeight`. Runs
  upper walls and where N has no room are skipped exactly as `guardRuns` does. Stairwell guard stays under `StairParams`.
- **Plan (per level):** upper level: the void outline solid thin, hatched, label "Boşluk" with the causing room's name
  ("Salon üstü boşluk"); lower level: unchanged except a small note on the tall room ("çift yükseklik, H = 5.6 m"). The
  stair's existing opening outline stays (`PlanStairWell`); a space void draws through a new `PlanVoid` next to `PlanStair` in
  `HomePlan`, rendered by `HomePlanSvg.tsx` and `HomeFloorPlan.tsx` (both small, same pattern as `home-plan-stairwell-*`).
- **Room editor (single room):** the tall room shows nothing new. An upper room that overlaps a tall room shows the cut like
  `roomStairView.ts` does for stairs (`stairwellRingsFor` successor).

## 7. API and schema

- **M1-M3: none.** Everything derives from rooms, levels, connections already returned by the homes API. No migration, no
  client regeneration.
- **M4 (manual voids): additive.** New table `home_voids` (`id`, `home_id` cascade, `level_id` cascade, `polygon` Json
  (<= 4 kB, `[x,z]` ring in the home frame, validated like `CONNECTION_PARAMS_MAX_BYTES`, `home.ts:35`), `cause_space_id`
  nullable `ON DELETE SET NULL`, `suppress` boolean for "this derived void is wrong", timestamps). Limits: 16 per home. New
  migration after the then-latest one (today `20261110100000_home_space_scan_pose`; main and the P3-8/M9 branches have newer
  ones, so re-check order at merge). Read as part of the home payload; writes follow the connection write path (owner only,
  same rate limits). OpenAPI + `packages/api-client` regenerate. Deploy needs the usual backup.
- P3-8a's building unit rule ("a unit whose spaces are taller than its storey marks the level above as void over its
  footprint", `P3-8a-building-model.md:135`) is the same fact at building scale. It reads `homeVoids()`; it does not define its own.

## 8. Area rules (with P3-8c homeAreaTable)

[P3-8c-plan-export.md](P3-8c-plan-export.md) §4 already says the stair footprint is counted on one level and "the void above marked 'boşluk'".
This spec makes that general:
- **Counted once, on the lower level:** the tall room's net area (`netArea`) is in the lower level's iç mekân total, as now.
- **Upper level:** each void appears as a row "Boşluk (<cause>)" with its area from `rings`, **excluded from every total**, in
  the group "merdiven ve sirkülasyon" for STAIR voids and a new line group "boşluk" for SPACE and MANUAL voids.
- A room cut by a void (an upper gallery floor overlapping the tall room) reports its net area **after** the cut; the removed
  part is the void row. The sum lower net + upper net + void rows therefore never double counts.
- `netArea` stays separate from `area` (P3-8c `PlanRoom` rule); voids do not touch `area` or the overview's nested pick.
- Legal use (title-deed, permit area) is not answered by the app (P3-8c wording).

## 9. Editor and UX

- M1-M3: no tool. The Home screen shows an info line on the tall room: "Çift yükseklik: üst katta boşluk oluşuyor" and a
  link "Üst katı düzenle".
- M4: a **Boşluk** tool in the plan (web first, then mobile): draw a polygon on the upper level, pick the cause (a room or
  "Elle"), set the guard (var/yok). Derived voids show a "Yanlış mı? Gizle" action that writes a `suppress` row. No resizing
  of derived voids; the way to change one is to change the room.
- A void never deletes or moves a room. If the user draws a manual void over an upper room, that room is cut (as a stair
  does); the room data is unchanged.

## 10. Tests

- Pure unit tests in `homeVoids.test.ts`: tall room, no upper room (void = footprint); partial overlap; upper room fully
  over (cut); 3-storey tall room; barely tall (no void, INFO warning); room outside the upper outline (dropped); stair void
  only (equals `HomeStair.stairwell`); stair inside a tall hall (merged); clipping failure falls back.
- Golden: `homeDollhouse.test.ts` and `homeShell.test.ts` unchanged outputs with no tall rooms; new fixture home for the
  gallery (`__golden__`). `homeShell.storeyGap.test.ts` still passes.
- `voidGuard`: runs skipped along walls; 1.0 m height; closed loop with no wall.
- Area: `homeAreaTable` fixtures, void row not in totals.
- Web/mobile plan snapshot for `PlanVoid` (testids `home-plan-void-<id>-<i>`).

## 11. Device steps (Türkçe, M2 sonrası, telefon + web)

1. Ev ekranında 2 katlı bir evde salonun tavanını 5.6 m yapın (oda düzenleyici, tavan yüksekliği). Üst katta salonun
   üstünde oda olmasın.
2. 3B maket: üst kat zemininde salonun üstü **açık** olmalı; çatı kapağı salonun üstünü kapatmamalı; üst katın boşluğa bakan
   kenarında korkuluk görünmeli.
3. Plan, üst kat: boşluk taralı, "Salon üstü boşluk" etiketi. Alt kat: salonda "çift yükseklik" notu.
4. Üst kata salonla kısmen çakışan bir oda ekleyin: oda salonun üstünde kesilmeli, korkuluk kesik kenarda görünmeli.
5. Tavanı 3.1 m'ye geri çekin: boşluk kaybolmalı, "tavan sonraki katın zeminini geçiyor" bilgisi çıkmalı.
6. Merdivenli evde mevcut merdiven boşluğu **aynen** kalmalı (karşılaştırma ekran görüntüsü).
7. Alan tablosu (P3-8c): salon bir kez sayılır, üst katta "Boşluk" satırı toplamda yok.

## 12. What this does not do

- No slab or floor construction model (the upper floor is still its rooms' floors); no structural beams or openings'
  load checks.
- No automatic room creation above or below; no clipping of walls through a void; no sloped voids.
- No regulation compliance check of guards beyond a default height.
- No building-level (multi-unit) voids: P3-8a reads this module.
- No duplication of LV raised areas, ceiling steps or recess holes.

## 13. Milestones

| | Content | Schema |
| --- | --- | --- |
| **6q-1** | `homeVoids()` pure, derivation rules, tests; `cutStairwells` / shell read it; no visual change for stairs | none |
| **6q-2** | space-void rendering in dollhouse and overview; `voidGuard`; INFO warnings | none |
| **6q-3** | plan marks (`PlanVoid`, web + mobile), area rows with P3-8c | none |
| **6q-4** | `home_voids` table, manual tool, suppress | migration |

Each is independent and reversible until 6q-4. Order matters: 6q-3 area rows wait for P3-8c-1 to land.

## 14. Open questions (recommendation first)

1. **Table or derive?** Recommend C (derive now, table at 6q-4); this revises P3-0 §3. Needs the owner's nod because P3-0 says table.
2. **Guard height and style default for a gallery:** recommend 1.00 m BAR, editable, until the architect pass confirms the
   regulation figure. Not in code today (stair guard defaults to `edgeHeight`).
3. **Barely tall rooms (< 0.3 m over the next floor):** recommend INFO only, no void, so rounding in scans cannot punch holes.
4. **Upper room overlapping a tall room:** recommend cut + a WARN-free state (the data is plausible: a gallery floor), over
   a new `OVERLAP_VOID` warning; revisit if scans produce false overlaps.

## 15. Self-critique

- The derivation treats "no upper room" as "no floor" because the model has no slab object. That is correct for today's
  data but a void then looks identical to a missing room; an upper level with a scan gap would show a false void. The INFO
  line and the manual `suppress` (6q-4) are the only mitigation.
- `voidGuard` height is a placeholder; the architect agent must confirm before it ships.
- Cross-level overlap is not flagged today (`overlaps` is per level); this spec removes the symptom for tall rooms only and
  does not add a general cross-level overlap check.
- File references are to the working tree of 2026-11-14 on `feature/p3-0-home-model`; the docs repo copy of P3-8c is ahead
  of that branch, so P3-8c line numbers are not quoted.

### Owner answers (2026-11-15, relayed by M9, all recommendations)
1. Derive voids now; the table comes at 6q-4 (revises P3-0 §3).
2. Gallery guard default 1.00 m BAR, editable.
3. Barely tall (< 0.3 m) is INFO only, no void.
4. Upper room over a tall room: cut, no warning.

## 16. Rev 2: build decisions after the architect review (2026-11-15)

**Corrected facts.** The stair edge / stairwell-guard height defaults to **1.10 m**, range 1.10-1.30 (`scene-schema/src/home.ts`
`edgeHeight`), and `stairCompliance.ts` fails a guard under 1.10 m (PAİY Md. 38). `WALL_HANDRAIL_HEIGHT` 0.9 m is the wall
handrail only. The 1.00 m gallery default in §6/§14 Q2 rested on the 0.9 m reading, so it goes back to the owner; until he
answers the guard is a constant 1.10 m. Nothing stores an edited height before 6q-4 (derived voids have no row), so "editable"
starts there. Line numbers cited in rev 1 have drifted; trust the function names.

**Derivation (replaces the matching rules of §5).**
- A SPACE void never comes from a space with `kind === 'STAIR_HALL'` or one that is the lower end of a STAIR connection
  (`stairRoomEligible`): its hole is the stairwell. On `evimStairHome.json` the Stairs hall is 1.71 m taller than the next
  floor and lies wholly under Living room 2; without this rule all 4.42 m² would be cut. Acceptance: Evim yields 0 SPACE voids
  and an unchanged `HomeStair.stairwell`.
- Tallness is tested per upper room at that room's own floor (floors of one level differ by up to 0.18 m in Evim), not at the
  level's median.
- Rings are clipped to the next level's closed outline (`LevelOutline.closed`): a tall wing beside a two-storey block is not
  a void. The shell keeps its own `tall` subtraction; only manual voids (6q-4) are ever added to its rings.
- An upper room is cut only where the overlap is at least 0.5 m² and at least 0.5 m deep (short side of its minimum-area
  rectangle); a thinner strip is scan misalignment and is left alone.
- An upper room that would lose 90 % or more of its floor is not cut: that is a stack with inconsistent heights, not a
  gallery. It gets one INFO (`VOID_HEIGHT_INCONSISTENT`). Below that the owner's answer 4 holds: cut, no warning.
- Parts of the tall room under a lowered ceiling (`ceilingAreas`) that does not reach the upper floor plus the margin are
  taken out of the footprint when `ceilingElevationAt` makes that simple; otherwise v1 states it does not handle them.
- Outdoor spaces of the upper level are never cut. A space without a ceiling height makes no void. The 0.5 m² minimum does
  not apply to stair rings.
- One exported table holds the thresholds (shell `TALL_MARGIN` 0.05, void 0.3, the cut tolerances) with a note per band.

**API of the engine.** `spaceVoids(input)` is stair-independent (memoised by the web on `home.updatedAt`);
`homeVoids(input, stairs)` adds the stair causes by delegating to `stairwellRingsFor`, so every stair output stays
byte-identical. `edgesNeedingGuard`, `ManualVoid`, `also[]` and `clearTopY` leave the type until something uses them.

**Rendering.** Void rooms do not join the dollhouse's `baseTall`: their walls stay at the low cut like every non-stair room
(§6's "walls continue up as today" was wrong for the dollhouse and overview). `homeLevelGrounds` and the single-room stair
view are unchanged in v1. A guard is drawn only on cut edges that lie inside an upper room; an open gallery edge on a room
boundary cannot be told from a wall today and waits for a wall-open flag (6q-4), so device step 2 of §11 applies only to
cut edges. The guard needs the guard path building extracted from `stairRailings.ts` with the stair output unchanged.

**Area, plan, DXF.** The area table reads the merged void list in place of `stairVoids`; stair-only homes keep today's
numbers and note text. A void stays a per-room deduction and note (`boşluk: çift yükseklik X m²`), not a new row type. The
building schedule is unchanged. `homePlan` takes optional `{ voids, stairs }`; the plan and DXF draw a void outline on the
existing stair-opening layer (no new DXF layer).

**Slices** (S1 and S3 can run beside P3-4; S2 after P3-4's dollhouse change; S4 and S5 after P3-4's plan slice):
| Slice | Content |
|---|---|
| S1 | `homeVoids.ts`: `spaceVoids`, thresholds table, tests incl. Evim (0 SPACE voids), wing, sliver, 90 % cap, three storeys |
| S2 | stair merge (`homeVoids`), dollhouse cut via `voidRingsFor` (stairs delegated), shell options; all Evim suites unchanged |
| S3 | gallery guard on cut edges (extract from `stairRailings.ts`), dollhouse `voidGuards`, web visibility |
| S4 | `homePlan` voids, area table merged deduction, plan drawing |
| S5 | web and phone plan marks, the info line |

**Owner, 2026-11-15:** the gallery guard is 1.10 m (asked again after the 0.9 m premise was corrected).

## 17. Rev 3: nearly equal edges (2026-12-24)

Rooms that share a wall have the same edge twice. Once each room is turned by its own scan frame the two copies differ in the last digits, and
positions are saved in whole or tenth millimetres, so edges on one line can lie up to about a millimetre apart. Polygon operations are made
robust against both; the outlines of stored homes keep their shape.

**One module for polygon operations.** `polygonClip.ts` in the scene engine is the only one that imports `polygon-clipping` (a test checks it;
tests and fixtures may import the library). It has the library's calls. Where no corner is near another corner or an edge without being exactly
on it, and no edge runs almost along an axis, the library's result is returned unchanged. Where the only such differences are float noise along an
axis (up to 1e-12 m), these coordinates are made equal and the operation runs once. Otherwise it runs on the input as given and on the input with
near-equal corners and edges joined on a grid of one micrometre. Where both give the same rings by area and perimeter, the result of the input as given is returned; where
they do not, the result of the joined input, in which corners of the input keep their coordinates and only new corners are on the grid. An
error on the input as given is answered from the joined input. When both fail the error is thrown and
the callers' fallbacks apply (`polygonClip.fallback.test.ts` runs the functions the API calls in that state).

**The library is patched.** `patches/polygon-clipping@0.15.7.patch` adds a step limit to
both builds. The version is pinned; pnpm fails the install when the patch does not apply or no longer matches a used version. It is a
production dependency of the engine although the build bundles it: an install without dev dependencies (the API image) would otherwise not use the
package, and pnpm refuses a patch that nothing uses. The Dockerfiles copy `patches/` before the install.

**Voids** (`homeVoids.ts`). The pieces of a void are closed over gaps, and slivers are taken off voids and cuts, both by `SAVED_STEP` (1 mm:
gaps and parts narrower than 2 mm go). A void or cut without a sliver is not touched. A change of area of 0.1 m2 or more is refused.

**Acceptance.**
- The gallery homes of the corpus and an L-shaped tall room (both ways), a U-shaped upper room, a mezzanine and a ring of upper rooms, turned, with
  positions not rounded, in 1 mm and in 0.1 mm: no part of an outline thinner than 3 mm, every void and cut has the area of the stored home, no void
  is smaller than one of its cuts (`homeVoidsFrame.test.ts`).
- For clean input the numbers are the library's own, for the floors of the stored homes to 1e-12 m (`polygonClip.test.ts`).
- Four recorded shell hashes changed. `a-evim` and `b-evim-merged`: the same number of vertices, faces, edges and rings, no coordinate moved by more
  than 1.5 micrometres. `f-villa` and `h-stress17`: the same vertices, one to one, and the same mesh areas; the order of the vertices differs, and in
  each home one quad is split along its other diagonal.
- The time limits of the building massing hold (`buildingPerfProxies.test.ts`, web `buildingPerf.test.ts`). No limit and no tolerance of an existing
  test changed.

**Not touched:** the thresholds of §5, the schema, the editor.
