# CV3-03 — Kitchen run engine: frame, layout, corners, openings, reflow, validation, fade, interior-wall runs

ClickUp: `z8tj1hrvfe` (parent `z8tj1hrvfa`). Status: **spec rev 2.1, 2026-11-03**.
- Rev 1 had an independent architect review ([CV3-03-architect-review.md](CV3-03-architect-review.md), approve with
  changes: B1, M1–M6, m1–m18). All findings are applied; the disposition is in §15.
- The owner's answers to the rev 1 questions are below.
- 03a is implemented (325f7983, review fixes 8877dca0, approved 84dfb969); 03b follows this revision. **Rev 2.1** applies
  the 03a code review
  ([CV3-03a-code-review.md](CV3-03a-code-review.md)); the changed rules are marked "rev 2.1" in I6, §5.1, §5.3, §5.4,
  §6.2, §6.3, §7, §8 and §15.

Plan: [CV3-00](CV3-00-custom-furniture-plan.md) rev 3.1, which is updated to ADR-03-1 in this revision. Builds on:
- [CV3-01a](CV3-01a-contracts.md) rev 2.2;
- [CV3-01b](CV3-01b-config-tables.md) rev 2.2;
- [CV3-02](CV3-02-carcass-geometry.md) rev 2.2 and [CV3-02-validation.md](CV3-02-validation.md).

Source: branch `feature/cv3-01a` at 746a4097. Also checked against `origin/main` f0fbe09a, which has no `KitchenRun`.

**Owner decisions (2026-11-03)**

| # | Decision |
|---|---|
| O1 (Q1) | Wall units of one run are **top-aligned** (I5). |
| O2 (Q2) | **Wall units on interior walls / partitions are in CV3-03.** The work is the separate part 03d (§9). |
| O3 (Q3) | A corner without a corner module (plain butt joint) is **allowed, with a `CORNER_DEAD` warning**. |
| D10 | Run modules fade with the run's wall. Interior walls never fade, so interior-wall runs do not fade (§9.5). |

## 1. Scope

**In:**
- the frame-independent run contract (§3);
- a pure run engine in `packages/scene-engine/src/runs/`, covering:
  - frame, layout and derived poses;
  - snapping, ripple, remove, resize and move;
  - corners (L, blind, none);
  - openings;
  - reflow as re-derivation;
  - detach and reattach;
  - validation and one geometric baseline;
  - the fade map;
- server pose normalisation, including the public share;
- the web editor:
  - the capability;
  - re-derivation on load, room edit and commit;
  - locks;
  - the D10 fade;
- base **and** wall runs on interior walls (03d);
- the dev perf design with real runs.

**Out:**
- **Run parts** (04): plinth, worktop, cornice and end-panel geometry. `inRun` stays `false`.
- **Kitchen editing UX** (05a):
  - the Mutfak tool, palette, configure sheet, run toolbar and auto-fill;
  - room- and structure-edit warning dialogs.
- **Prices** (05b/07).
- **Slot frame, fit and `SLOT_MISFIT`; `HOB_CLEARANCE`** (06).
- **Islands** (D7).
- **Free (non-run) wall items on interior walls:** shelves, TVs and the like are a later editor feature. In 03 only
  run members use interior faces.
- **The flag** `CUSTOM_FURNITURE_ENABLED` stays off until at least 06 (§13).

## 2. Verified current state (746a4097)

| Fact | Source |
|---|---|
| **Run schema.** `KitchenRunSchema` is `{id, kind, wall: {wallId}\|{structureId, side}, start, end, fixedEnd, corner?, plinth?, cornice?}`, strict, max 8. It has one `corner` only, so a U back run cannot be expressed. **Not on `main`**: `git show origin/main:packages/scene-schema/src/index.ts` has no `KitchenRun`. | `scene-schema/src/index.ts:500-524`, `:546` |
| **No along-run offset.** `PlacedItem` has `config`, `runId` and `slot`; a module's place is only its world `position`. | `index.ts:313-334` |
| **`start`/`end` move with the room.** They count from the wall's start vertex, and the room is re-anchored to (0,0) on every polygon update. | `rooms.service.ts:590` |
| **Room-edit hooks.** They skip `runId` only (not slot guests). The editor floor relevel sets `y = floorElevationAt` for every FLOOR item. `setRoom` maps `scene`, `past` and `future` through `relevel` and is itself no undo step. | `wallReproject.ts:169`, `:264`; `mountRules.ts:114`; `editor.store.ts:2962-3003` |
| **CV3 cross-item rules and the stored baseline.** The CV3 cross-item rules are BLOCKs with a stored-scene key baseline (`issueKey` = code, sorted itemIds, runId, reason); the baseline takes no room. `customFieldsOf` excludes position; `hasCustomFields` does not know `runOffset`. `placementCount` counts one per run (D9). | `customFurniture.ts:35-39`, `:76-195`, `:295-316` |
| **Per-item BLOCKs.** `VERTICAL_BOUNDARY`, `STEP_STRADDLE`, `OPENING_FRAME_COLLISION`, `STRUCTURE_COLLISION`, `DOOR_SWING`, `ROOM_BOUNDARY` and `WALL_PENETRATION` have no baseline. `WALL_TOO_SHORT` softens `ROOM_BOUNDARY`. | `validation.ts:447-650` |
| **Overlap checks.** `ITEM_OVERLAP` is FLOOR-only and a WARNING. SAT counts contact within 1e-4 m as no overlap. | `validation.ts:708-750`; `geometry.ts:69-100` |
| **Wall rotation.** `placedItemRotationY` derives a WALL item's rotation from `walls[wallIndex]`; with no index it returns 0. | `geometry.ts:24-31` |
| **Wall frame.** For a CCW ring, `inwardNormal = (−dir.z, dir.x)`. An item with `rotationY = atan2(n.x, n.z)` has local +X = `dir`. | `polygon.ts:146-163`; `snap.ts:72-78` |
| **`resolveWall`.** Room wall by id; interior face A/B = `interiorWallFaces(s)[0/1]`. Both faces run along the axis `dir`; face B's normal is −axis normal. The axis start is the structure's local −X end. Structure openings use axis offsets, valid on both faces. | `wallIds.ts:222-245`; `structureOpenings.ts:11-66`; `index.ts:183-202` |
| **Interior walls are drawn but never faded:** "they stand inside the room". | `RoomShell.tsx:1251` |
| **Corner modules.** Corner sits at local (−W/2, −D/2). Leg depths 0.60/0.35. `BLIND_PART_W` 0.60, `HANDLE_OVERHANG_MAX` 0.035, `FRONT_T` 0.018, `FRONT_GAP` 0.002. The envelope depth includes the front. `runPlinthHeightOf` = `plinthH`. | `carcass/parts.ts:12-14`, `:555-610`; `carcass/constants.ts:72-125` |
| **Item fade.** WALL items (by `wallIndex`) and CEILING items fade; floor items do not. | `three/shellFade.ts:22-29`; `PlacedItemMesh.tsx:1184-1195` |
| **Web.** It declares no capability, so CV3 designs open read-only. `inRun: false`. | `editor.api.ts:226-230`; `ConfiguredItemMesh.tsx:76` |
| **Save order.** Parse → capability → flag → item cap → catalogue → `CONFIG_*` → surfaces/openings → quota → `evaluate` → compare-and-set write. The write does not re-parse the scene. Every read parses, and `Vec3Schema` is finite. | `designs.service.ts:198-353`, `:316-323`, `:676`; `index.ts:39-42` |
| **Share.** It filters with `filterSceneItems` before rendering. | `sharing.service.ts:126-130` |
| **Old run shape in tests.** API e2e suites build runs in the 01a shape: `config-line-seed.e2e.ts`, `config-templates.e2e.ts`, `custom-furniture-guard.e2e.ts`, and `designs-capabilities.spec.ts`. | `apps/api/test`, `apps/api/src/rooms` |
| **Deploy.** `infra/deploy.sh` starts api and web in one `compose up -d`. | `infra/deploy.sh:37` |
| **Perf.** The dev perf design has 25 modules and no runs. Phone gate (normal mode): 172 draws including the room. Budget: ≤ 4 draws and ≤ 600 tris per module, ≤ 15k tris for the 25-module U. | `prisma/dev/perf-kitchen.ts:1-4`; `CV3-02-validation.md`; `CV3-00` §8 |

## 3. Contract (ADR-03-1): runs are frame-independent

**Problem.**
- `start`/`end` from the wall start, plus module places stored only as world positions, change meaning on any room
  edit, re-anchor or rotation.
- Designs that were not open have no old room to reproject from (CV3-00 F2).
- A write-back reflow would also make "unchanged stored content" unrecognisable.

**Decision.** Store only room-independent quantities, and derive every pose. 01a's run fields are **replaced**, with no
legacy reader:
- the run schema has never reached `main`;
- local dev and e2e databases are reset or re-seeded.

```ts
KitchenRunSchema = z.object({
  id, kind: z.enum(['BASE', 'WALL']), wall: KitchenRunWallRef,              // unchanged
  fixedEnd: z.enum(['START', 'END']).default('START'),                      // the wall end the run is measured from
  inset: z.number().min(0).max(RUN_MAX_M).default(0),                       // that wall end → the run's fixed end
  corners: z.object({ start: RunId.optional(), end: RunId.optional() }).strict().optional(), // by WALL vertex
  plinth?, cornice?,                                                         // unchanged; geometry is 04's
}).strict();                                                                 // RUN_MAX_M = 30
PlacedItemSchema += { runOffset: z.number().min(0).max(RUN_MAX_M).optional() }  // the run's fixed end → near edge
```
- **No `length` (m2).** The span follows the members. It runs from the fixed end to the far edge of the farthest
  member, or to the wall vertex at a free end that has a `corners` entry. Wall growth therefore never "unlinks" a
  corner, and an under-filled wall is no warning.
- **`corners.start`/`.end`** name the run that meets this one at the wall's start or end vertex. Reciprocity stays
  `CORNER_NOT_RECIPROCAL`, adapted to the new field.
- **What a room edit changes.** A room edit, re-anchor, rotation or structure move **changes no stored run or member
  field**. Only cached poses change (`position`, `rotationY`, `wallIndex`), and they are re-derived (§5.6).
- **`runOffset` is CV3 content** (m13):
  - `hasCustomFields` and `requiredSceneCapabilities` include it;
  - it stays out of `customFieldsOf`, so moving a module is not a template or flag "change" (01a §7, 01b C1);
  - `runOffset` without `runId` is `RUN_OFFSET_ORPHAN`.
- **Capability (carry-over 1).**
  - `custom-furniture-v1` means "round-trips the CV3 scene fields as of 03"; 03d adds no scene field. The web declares
    the key in 03c.
  - **Any later field** on a CV3 object gets a new key (`custom-furniture-v2`, …) that is required when the field is
    present, so a stale tab cannot strip it.
  - A field on a `.strict()` object (run, config) **also moves the rollback floor**: an older API fails to read it
    (500), and does not merely strip it.
  - Old builds keep 01a's behaviour: read-only plus the reload message, and 409 on writes of CV3 scenes.

**Consequences.**
- Easier:
  - no fan-out, no old-room dependency and no write-back;
  - open and unopened designs behave identically.
- Harder:
  - every consumer needs derived poses, so they are cached in `position` and normalised on the server and in the
    share (§7);
  - the 01a fields and fixtures change in 03a;
  - the rollback floor is the 03a schema commit (§13).

## 4. Data invariants

- **I1. Members.** A member has:
  - `runId` naming an existing run;
  - `config` and `runOffset`;
  - anchor `CONFIG_MODULE_ANCHOR[moduleType]`;
  - no `slot` and no `parentItemId`.
- **I2. Kinds and line.**
  - A BASE run holds BASE*, TALL*, FILLER and END_PANEL.
  - A WALL run holds WALL and WALL_CORNER, including `panelOnly` fillers.
  - All members share one line.
- **I3. Frame.**
  - On the resolved wall or face (length L), the fixed end is at `F = inset` (START) or `L − inset` (END).
  - Span coordinate: `t` from F, with `σ = +1` (START) or `−1` (END).
- **I4. Intervals.**
  - A member occupies `[runOffset, runOffset + config.width]` in `t`; for corner modules that is leg A.
  - Within a run, intervals do not overlap (1 mm tolerance) and stay on the wall.
- **I5. Derived pose** (the only source of a member's `position`, `rotationY` and `wallIndex`):
  - **Centre:** along-wall centre `F + σ·(runOffset + w/2)`; world centre `start + dir·along + n·depth/2`.
  - **Rotation:** `rotationY = atan2(n.x, n.z)`. Modules are never mirrored.
  - **BASE runs:** `y = floorElevationAt(centre)`, and `wallIndex` is removed.
  - **WALL runs, top-aligned (O1):** `y = top − height`, where
    `top = min(line.wallUnitBottom + max member height, lowest local ceiling over the members)`. `wallIndex` is the
    room wall index, and is removed on interior faces (03d).
  - **Fallback (m6):** a member whose `moduleType` or line is unknown keeps its cached pose, and the WALL top is taken
    from the others.
- **I6. Slot guests (carry-over 4).**
  - Every slot guest moves rigidly with its host: `guest' = hostAfter ∘ hostBefore⁻¹ ∘ guestBefore`. The "before"
    poses come from the **pre-edit** scene (M2).
  - **Rev 2.1 (review B1):** SURFACE guests whose root is a member, recessed ones included, are carried the same way
    by `applyRunPoses`, transitively (a guest on a slot guest). The editor's later `carryGuests` must therefore skip
    them (03c).
  - The guest's place inside the host is 06.
- **I7. Corners.**
  - Only between runs of one kind on two **room** walls that share a vertex.
  - A `corners` entry at the fixed end needs `inset = 0`.
  - Interior-face runs have no corners (03d).
- **I8. Quota (D9, unchanged).**
  - One placement per run; members and valid guests are free.
  - At most 8 runs and 60 members.
  - The editor never leaves an empty run (m10).
- **I9. Finite poses (M5).** A non-finite derived pose is never written: the member keeps its cached pose and the run
  is `RUN_DETACHED {reason: 'degenerate'}`.

## 5. Engine (03a, pure TS, `packages/scene-engine/src/runs/`)

### 5.1 Frame
```ts
interface RunFrame { runId; kind; wall: WallSegment; roomWallIndex: number | null; sigma: 1 | -1; fixedAlong: number; wallLength: number }
type RunDetach = 'wall-missing' | 'no-wall-ids' | 'face-swapped' | 'corner-moved' | 'degenerate';
function runFrame(room: RoomDocument, run: KitchenRun, scene: SceneDocument): RunFrame | { detached: RunDetach };
```
- **Degenerate walls:** walls shorter than 1 mm, or with a non-finite direction, are `degenerate`.
- **`face-swapped`:** the members' cached `rotationY` differs from the face normal by more than 90°.
  - **Rev 2.1 (review m1): interior faces only.** A room wall's inward normal is fixed by the winding, so on a room
    wall the check would only detect stale cached rotations.
  - The check is **path-dependent** (m4): one 120° rotation detaches the run, while two 60° rotations with a save in
    between do not. This is intended, and a test covers each path.
- **`corner-moved`** (m3): the run has a `corners` entry at its **fixed** end, and the partner is no longer on the
  adjacent wall at that vertex. A wall split or a deleted vertex causes this; it keeps the run from jumping to a mid
  vertex.
- **In 03a:** a WALL run on an interior face is `RUN_WALL_UNSUPPORTED` until 03d.

### 5.2 Layout and poses
```ts
interface RunMember { item; moduleType: ConfigModuleType | null; lineId: string | null; width; depth; height; t0; t1; derived: boolean }
interface RunLayout { run; frame: RunFrame | null; detach?: RunDetach; members: RunMember[] /* by t0 */;
                      extent: [number, number]; gaps: { t0; width; suggestion: 'filler' | 'module' | 'shift' }[] }
interface RunsLayout { runs: Map<string, RunLayout>; corners: CornerResolution[]; memberOf: Map<string, string>;
                       fadeWall: Map<string, number> }
function layoutRuns(room, scene, dims, templates?: TemplateCatalog | null): RunsLayout;
function applyRunPoses(room, scene, dims, templates?, before: SceneDocument = scene): SceneDocument;
```
- **`applyRunPoses`** applies I5, I6 and I9.
  - It returns the same object when nothing moves by more than 1e-4 m, and is idempotent.
  - It never changes `runOffset`, `inset`, widths or any other user field.
- **Gaps:** only between the fixed end (when it is not a corner end) and the first member, and between members;
  corner ends are §5.3. Gaps under 1 mm are ignored. The suggestion is `filler` for 0.03–0.15 m, `module` above that
  and `shift` below.

### 5.3 Corners (carry-over 2; O3)
```ts
interface CornerResolution { vertex: number; runs: [string, string]; linked: boolean;
  status: 'ok' | 'angle' | 'reflex' | 'not-adjacent'; angleDeg: number; owner: string; joiner: string;
  type: 'L' | 'BLIND' | 'NONE'; ownerOffsetMin: number; joinerReserve: number }
function sweepClear(fixed: readonly Vec2[], moving: readonly Vec2[], dir: Vec2): number;   // may return +Infinity
```
- **Which pairs are resolved.**
  - Linked pairs (`corners`).
  - **Implicit pairs** (M3c): two runs of one kind on adjacent room walls, both with a member within 1.5 m of the
    shared vertex, without a link. These are resolved as `type 'NONE'`.
- **Geometry.**
  - Vertex `v` between wall i−1 (run P, at its END) and wall i (run Q, at its START).
  - Interior angle `θ = ∠(u_o, u_j)`.
  - Reflex if `cross(dir_{i−1}, dir_i) ≤ 0`.
- **Owner.**
  - The run whose corner-end module is `BASE_CORNER_L` or `WALL_CORNER` (valid only in Q, since the module's corner is
    its local −X end).
  - Or the run with `BASE_CORNER_BLIND` whose `blindSide` is toward `v` (`'L'` in Q, `'R'` in P).
  - With neither, the type is `NONE`. **Rev 2.1 (review M4):** a plain butt joint may run either way, so both owner
    assignments (Q owner / P joiner, and P owner / Q joiner) are evaluated. The one that clears wins, with Q first on a
    tie. When neither clears, the one with the smaller shortfall is reported.
  - With both, `CORNER_CONFLICT`.
- **By status (M3):**
  - **`ok`** (85°–95°): all three types; offsets as below.
  - **`angle`:** resolved as `NONE` with `sweepClear` (valid at any angle). A corner or blind module at the vertex is
    `CORNER_MISMATCH`.
  - **`reflex`:** nothing beyond the per-item checks; the runs diverge. A corner module there is `CORNER_MISMATCH`.
  - **`not-adjacent`:** a linked free end whose partner is no longer adjacent gives `CORNER_MISMATCH`.
- **Offsets.** All are computed with `sweepClear` on envelope boxes (exact for the L's W×D box). `+∞` means a
  collision.
- **Closed-form test oracle**, in the owner frame (`u_o = (1,0)`, `u_j = (cos θ, sin θ)`, `cot⁺ = max(0, cot θ)`,
  `cos⁺ = max(0, cos θ)`). These are computed only for `ok` corners, so `sin θ ≥ sin 85°` (M5).
  - `ownerOffsetMin`:
    - L: `D_L·cot⁺θ`.
    - NONE: `d_o·cot⁺θ`.
    - BLIND: `max(d_o·cot⁺θ, (d_j + d_o·cos θ)/sin θ + BLIND_PULL_MIN − BLIND_PART_W)`.
  - `joinerReserve`:
    - NONE and BLIND: `(d_o + d_j·cos⁺θ)/sin θ`.
    - L: `D_L` **at 90° only** (m12); other angles are checked by sweep properties only.
  - Pinned values: 0.079 (L, 85°); 0.655 / 0.600 / 0.602 (NONE at 85°/90°/95°); 0.055 (BLIND, 90°); 0.0048
    (BLIND, 95°).
- **`BLIND_PULL_MIN` = 0.055 m (m11 decision).**
  - The joiner's envelope already includes its fronts, so its front plane is at `d_j`.
  - The clearance needed beyond that plane is:
    - the joiner's handle tips: `HANDLE_OVERHANG_MAX` = 0.035;
    - plus the blind door's own leaf when it is opened 90° on a corner-side hinge: `FRONT_T + FRONT_GAP` = 0.020. This
      is the worst case, because the leaf then stands on the corner side of the hinge line.
  - So `BLIND_PULL_MIN = HANDLE_OVERHANG_MAX + FRONT_T + FRONT_GAP`: same number as before, with a corrected
    derivation and no double count.
  - The CV3-02 §4 note ("the perpendicular run's fronts stand in front of that line") must be reworded in CV3-02's next
    revision. I may not edit that file in this task.
- **Checks:**
  - an actual offset below its minimum by more than 1 mm → `CORNER_COLLISION`, or `BLIND_CORNER_CLEARANCE` for the
    blind pull rule;
  - more than 3 mm above its minimum → `CORNER_GAP`;
  - `NONE` with an owner corner-end module that has fronts → `CORNER_DEAD` (O3).
- **Editor ops** snap to `ownerOffsetMin` and `joinerReserve`.
- **Rev 2.1 (re-review r4, for 05a):** since M4, which run owns a plain corner follows the current arrangement, and so do
  the corner limits the operations snap to. In 05a the owner chooses the corner direction explicitly (or the snap offers
  both assignments).

### 5.4 Openings
`openingSpans(room, frame)` projects `openingFrameFootprint` corners onto the frame. It covers room openings, and
`structureOpenings` on faces (03d). Doors get 0.05 m (`OPENING_END_MARGIN`) on each side.
- **Rev 2.1 (review m3):** an `OPENING` with a sill of at most `WINDOW_WORKTOP_CLEARANCE` counts as a door, and any other
  `OPENING` is window-like. Validation and the editing operations share one predicate (`isDoorLike`).
- **`RUN_OPENING_CONFLICT`:**
  - a door meets the run extent: BASE runs always; WALL runs when the door top is above the lowest member bottom;
  - in a BASE run, a window meets a BASE-family member with `sillHeight < member top + 0.02 m`.
- **`WALL_UNIT_OVER_WINDOW`:** a WALL member, or a member taller than `FLOOR_TALL_MIN_HEIGHT`, whose interval and
  vertical band meet a window.
- The per-item `OPENING_FRAME_COLLISION` and `DOOR_SWING` stay; they are softened through §6.3 when the room causes
  them.

### 5.5 Editing operations (used by 05a; tested in 03a)
```ts
snapAlongRun(layout, width, t, threshold = 0.05): { runOffset; snappedTo: 'fixed-end' | 'neighbour' | 'corner' | null };
insertIntoRun(layout, item: { id; width }, runOffset, mode: 'ripple' | 'refuse'):
  { ok: true; offsets: Map<string, number> } | { ok: false; reason: 'overflow' | 'occupied' | 'opening' | 'corner' };
removeFromRun(layout, itemId, close: boolean): { offsets: Map<string, number>; removeRun: boolean };
resizeInRun(layout, itemId, width); moveInRun(layout, itemId, runOffset);
suggestReattach(room, run, scene, dims): KitchenRunWallRef | null;
```
- **Ripple** moves only members beyond the insertion point, toward the far end. It refuses when a member would:
  - leave the wall;
  - cross a door;
  - enter a corner reservation.
- **Only `removeFromRun(close: true)` moves members toward the fixed end.** `removeRun` is true when the run becomes
  empty; the caller also removes the partner's reciprocal `corners` entry, using `filterSceneItems` (m10).
- **`suggestReattach`** returns a wall or face that is:
  - parallel within 5° to the members' cached `rotationY`;
  - within 0.30 m of their back faces;
  - long enough.
  The swapped face is also a candidate. It is never applied automatically.

### 5.6 Reflow (carry-over 6)
- Reflow means `applyRunPoses` under the new room or structure. The fixed end follows its wall end or corner, and
  member offsets and widths are kept. The far end gives `RUN_OVERFLOW`, `CORNER_COLLISION` or `CORNER_GAP`.
- **Nothing is deleted or written** to runs or members.
- **Room walls** come from `reconcileWallIds` (01a §3.3). **Structure faces** come from the structure id plus `side`;
  ids follow the opening-id rule (01a §3.3 rule 9).
- **Retired references:** a retired id, a deleted structure, a face swap or a moved fixed corner gives `RUN_DETACHED`,
  with `suggestReattach` as the repair.

### 5.7 Constants
`RUN_EPS` 0.001 · `CORNER_ANGLE_TOL` 5° · `CORNER_GAP_TOL` 0.003 · `IMPLICIT_CORNER_REACH` 1.5 · `RUN_SNAP` 0.05 ·
`FILLER_RANGE` [0.03, 0.15] · `BLIND_PULL_MIN` 0.055 · `WINDOW_WORKTOP_CLEARANCE` 0.02 · `REATTACH_BAND` 0.30 ·
`RUN_MAX_M` 30 (metres).

## 6. Validation (carry-over 7)

### 6.1 Severity classes
- **S, structural:** computable from the scene and the catalogue **alone** (M4 rule).
  - BLOCK, unless the stored scene has the same issue key (existing `customFurnitureBaselineOf`); then WARNING.
- **G, geometric:** any code whose result depends on the room or structures.
  - BLOCK, unless its key is in the **geometric baseline** (§6.3); then WARNING.
- **W:** always WARNING.

### 6.2 Codes (new in 03; `details.runId` always set)

| Code | Class | When | itemIds / details |
|---|---|---|---|
| `RUN_ITEM_UNPLACED` | S | member without `runOffset` (crafted input) | member |
| `RUN_OFFSET_ORPHAN` | S | `runOffset` without `runId` | item |
| `RUN_KIND_MISMATCH` | S | module family, or the anchor (m14), does not match the run kind | member; `moduleType`, `anchor` |
| `RUN_LINE_MIXED` | S | members of more than one line | members |
| `RUN_MODULE_OVERLAP` | S | two member intervals overlap by more than 1 mm | pair; `overlap` |
| `RUN_PLINTH_MISMATCH` | S | `plinth.height ≠ runPlinthHeightOf(line)` (carry-over 3) | — |
| ~~`RUN_WALL_UNSUPPORTED`~~ | — | removed in 03d (WALL runs on interior faces are supported) | — |
| `CORNER_INVALID` | S | a `corners` entry on an interior-face run, between kinds, or at a fixed end with `inset > 0` | — ; `reason` |
| `CORNER_MODULE_MISPLACED` | S | a corner or blind module that is not its run's end module on the corner side, or a blind module facing away | member |
| `CORNER_CONFLICT` | S | both runs at a linked vertex have corner modules | both |
| `SLOT_GUEST_IN_RUN` | S | an item with both `slot` and `runId` | item |
| `RUN_DETACHED` | G | `runFrame` detached, or a non-finite pose | members; `reason` |
| `RUN_OVERFLOW` | G | a member beyond the wall | members |
| `RUN_SPAN_OVERLAP` | G (M4) | two runs of one kind on one wall or face overlap by more than 1 mm | — ; `otherRunId` |
| `RUN_OPENING_CONFLICT` | G | §5.4 | members or —; `openingId`, `kind` |
| `WALL_UNIT_OVER_WINDOW` | G | §5.4 | member; `openingId` |
| `RUN_STACK_CONFLICT` | G | a WALL member's interval and band meet a tall member of a BASE run on the same wall or face | pair |
| `CORNER_MISMATCH` | G | §5.3 (`angle`/`reflex` with a corner module, or `not-adjacent`) | members; `status`, `angleDeg` |
| `CORNER_COLLISION` | G | §5.3, linked or implicit | pair; `overlap` |
| `BLIND_CORNER_CLEARANCE` | G | blind door edge closer than `BLIND_PULL_MIN` to the joiner front | member |
| `RUN_GAP` | W | §5.2 | — ; `t0`, `width`, `suggestion` |
| `CORNER_GAP` | W | §5.3 | — ; `gap`, `suggestion` |
| `CORNER_DEAD` | W | §5.3 (O3) | owner module |

- `CORNER_NOT_RECIPROCAL` (01a) is adapted to `corners`.
- `SLOT_MISFIT` and `HOB_CLEARANCE` are reserved for 06.
- **New `ITEM_OVERLAP` WARNING, `details.kind: 'wall'` (m16):** two WALL-anchored items whose footprints and vertical
  bands overlap, when they are not members of the same run. This covers free shelves against wall units, and T-joins
  of different runs. At least one item of the pair is a run member, so two free wall items keep today's behaviour.
- **Rev 2.1 (review M1, M2): issue keys.**
  - Member-keyed G codes are emitted **one issue per member** (`RUN_DETACHED`, `RUN_OPENING_CONFLICT`, `RUN_OVERFLOW`),
    so deleting one affected member leaves the others' keys unchanged.
  - The discriminating detail is part of the key (`details.key`, read by `issueKey`):
    - `RUN_SPAN_OVERLAP`: the sorted run pair;
    - opening codes: `openingId:kind`;
    - `CORNER_MISMATCH`: `status:side`;
    - `CORNER_COLLISION` and `BLIND_CORNER_CLEARANCE`: `role:side`.

### 6.3 Geometric baseline and integration into `validateScene` (B1 + M1, one mechanism)
1. **Derive first.** `validateScene` calls `applyRunPoses` on its input, then builds `layoutRuns` once.
2. **Scope.** The run members of resolved runs, their slot guests, and SURFACE guests whose root is a member.
3. **Geometric baseline.**
   - Definition: `runGeometryBaselineOf(room, stored, dims, templates)` returns the issue keys (existing `issueKey`) of:
     - every G code;
     - the softened per-item codes below, computed for the scope items of `applyRunPoses(room, stored)`.
   - Room: the **current** room.
   - Cost: the per-item checks are factored out of the item loop (`itemIssues(p, ctx)`) and run only for those items.
     No floor-pair or walkway pass.
   - Baseline field: `CustomFurnitureBaseline.geometry` holds it.
   - **Rev 2.1 (review M3): geometric signature.** Each baseline key also carries the signature of the items it names,
     taken from the scene as submitted:
     - a member: run, run frame (`kind`, `wall`, `fixedEnd`, `inset`), `runOffset` and config width, depth and height;
     - a guest: its pose relative to its host;
     - with no items: the run frames.
     A moved or resized member, or a moved guest, therefore no longer matches and blocks. Finish and option changes,
     and room edits, keep the match.
   - **Rev 2.1 (review m6):** `runGeometryBaselineOf` takes the caller's `wallTolerance` / `walkwayWidth`.
   - **Rev 2.1 (re-review r1, r2, applied in 03b):**
     - a run's signature also holds its member extent (rounded), so members that push a run further into a softened
       span overlap block;
     - a member's signature includes its `productId`.
   - Server: builds it in `evaluate` from the stored scene and the room row.
   - Editor: builds it from the stored scene and its current room, memoised on both.
4. **Softened per-item codes** (WARNING when the key is in the geometric baseline, else unchanged):
   - `ROOM_BOUNDARY`, `VERTICAL_BOUNDARY`, `STEP_STRADDLE`, `OPENING_FRAME_COLLISION`, `DOOR_SWING`,
     `STRUCTURE_COLLISION` and `WALL_PENETRATION`;
   - and every G code.
   - Free items keep today's behaviour, because the baseline holds keys of scope items only.
5. **Claim.** A room or structure edit that produces only these codes on unchanged run content never refuses autosave.
   §10 has **one e2e per listed code**; the claim holds only for the listed codes.
6. **`ITEM_OVERLAP` exemptions.** These pairs are skipped:
   - members of the same **resolved** run with **derived** poses (m5);
   - the corner-end members of a resolved (linked or implicit) corner;
   - a slot guest and its host.
   Detached members, unplaced members and unrelated runs keep `ITEM_OVERLAP`.
7. `runIssues` is pushed after `customFurnitureIssues`.

## 7. Server (03b, carry-over 8)

- **Normalise before validating.** In `save` and `check`, after `assertConfiguredItems`:
  1. load the room once;
  2. `scene = applyRunPoses(roomDoc, scene, dims, templates)`, with `before` = the submitted scene, **not** the stored
     one. **Rev 2.1 (review m7):** the client's guest poses are relative to its own cached host poses. The stored
     scene would discard a guest the client moved or added.
  3. quota, then `evaluate`;
  4. `SceneDocumentSchema.parse(scene)` on the normalised scene (M5);
  5. the compare-and-set write.
  If the parse fails, the request is 400 `SCENE_INVALID` and nothing is written.
- **No clamping of user intent.** `runOffset`, `inset` and widths are never changed. Issues use the existing 400
  `PLACEMENT_BLOCKED`; there are no new HTTP codes.
- **`get`/`evaluate`** validate derived poses and write nothing.
- **Unchanged:** quota D9, the run limit, the flag rule (runs compared by `stable(run)` in the new shape) and the
  capability guard.
- **Room PATCH:** no fan-out; room edits never touch designs.
- **Public share** (m7): `applyRunPoses` with the room **before** `filterSceneItems`. The SharePage renders as it is
  and needs no engine change.
- **Copies** keep wall, structure, run and item ids.
- **Regeneration:** OpenAPI and the client are regenerated. The payload test adds `runOffset` and stays under 90 % of
  192 kB.
- **Dev seed (dev only):** `perf-kitchen.ts` builds real runs through a shared builder:
  - BASE and WALL runs on walls 3, 0 and 1;
  - an L corner at vertex 0;
  - a blind corner at vertex 1 (side R, pull 0.06).
  The e2e test asserts no BLOCK and the exact expected WARNINGs. 03d adds a partition with a base and a wall run to
  the seed.

- **As implemented (03b):**
  - `DesignsService.normalise(room, scene, catalogue)` derives poses with `before` = the submitted scene and re-parses;
    `save` and `check` call it after `assertConfiguredItems` and pass the loaded room to `evaluate`.
  - The public share normalises through `normalisedForShare` (full catalogue, before `filterSceneItems`). A share never
    fails on a pose: it then shows the stored scene.
  - The non-finite 400 is covered by a unit test (the engine's I9 guard makes it unreachable through the API, so the
    e2e cannot provoke it).
  - The OpenAPI document and `@keyif/api-client` were regenerated; the scene is an untyped object there, so nothing
    changed.
- **03b reviews ([code](CV3-03b-code-review.md), [API/security](CV3-03b-api-security-review.md)):**
  - **Security 1 (fixed):**
    - `save` and `check` refuse a run whose member count is above `max(RUN_ITEM_LIMIT, the stored count for that
      run)`. This is 422 `RUN_ITEM_LIMIT`, raised before any engine work.
    - `RUN_MODULE_OVERLAP` (a sweep) and `RUN_STACK_CONFLICT` (the first tall unit per wall unit) are emitted linearly.
    - The issue-list caps for `check` and GET, and the quadratic `ITEM_OVERLAP`, predate this branch and are tracked
      on `main` (ClickUp).
  - **Security 2 (fixed):** the perf-seed gate refuses query-parameter connection overrides and checks the host, port
    and database as the `pg` driver resolves them.
  - **Security 3 / code m2 (fixed):** the share loads the catalogue once, uses the room it already holds, computes the
    cost only (`shareView`), and logs a normalisation fallback with the design id.
  - **Accepted (security 4):** in a share, a published WALL unit's derived height can reveal the height of a hidden
    (unpublished) member of its run, because top alignment uses every known member (m7). Only one catalogue dimension
    is exposed, in the owner's own scene.
  - **Accepted (security 5):** with the flag off, members of stored runs can still be moved along their run
    (`runOffset` is not part of the CV3 identity, m13), and the server re-derives their poses. Adding `runOffset` to a
    non-CV3 item, or changing `inset`, `corners` or `fixedEnd`, is still flag-gated. The flag does not freeze stored
    kitchens.
  - **Note (security 6):** a stored 01a-shaped run is now a 500 on read. `main` never had one; local and e2e databases
    seeded before 325f7983 need a reseed before use. The rollback floor is unchanged (§13).
  - **Code m1 (fixed):** a run's key uses only its far end (`r4(max t1)`), so deleting a module at the fixed end keeps
    a softened span overlap a WARNING.
- **Rev 2.1 (review m8): ship 03a only together with 03b.** Until 03b, `validateScene` judges derived poses while
  `save` stores the client's cached poses. This is harmless while the flag is off, but 03a must not be deployed alone;
  the rollback floor is already the 03a commit (§13).

## 8. Web (03c)

1. **Capability:** `SUPPORTED_SCENE_CAPABILITIES = ['custom-furniture-v1']` (`editor.api.ts:226`).
2. **`load`:** `repairDetachedWallItems` → `pinFixedItems` → `applyRunPoses`. Not dirty and not undoable.
3. **`setRoom`:** `applyRunPoses` runs **inside `relevel`**, so `scene`, `past` and `future` are re-derived for the
   new room (m8). `setRoom` remains a non-undoable room sync, as today.
   - Order inside `relevel`: reproject → pin → floor relevel → `applyRunPoses(…, before = original)` →
     `carryAndRelevel`.
   - Members and slot guests are skipped by all three earlier steps (M2), so the "before" poses are the pre-edit ones.
4. **Hook exclusions (M2, engine change in 03a):** `reprojectWallItems`, `repairDetachedWallItems`, `pinFixedItems`
   and the floor relevel skip `runId` **and the slot guests of members** (`runOwnedPredicate`). **Rev 2.1 (review
   m2):** slot guests of a free configured host keep moving with the hooks. The floor relevel in the store is 03c.
5. **Locks until 05a (m9).** These actions are refused with `placementNotice: 'editor.run.locked'` (tr/en) for members
   and slot guests:
   - `moveItem` (drag and keyboard nudge), `setItemHeight`, `setRotation`;
   - anchor switch, replace, family swap, duplicate;
   - `addBundle` targeting a member;
   - generic `commit` mutations.
   Also, **`commit()` runs `applyRunPoses` as its last step**, so a missed lock cannot desync the editor from server
   normalisation.
   - **Delete** is allowed. It removes the member's slot guests, and, when it removes the last member, the run and the
     partner's `corners` entry (m10).
6. **D10 fade (carry-over 5):**
   - `itemFadeAlpha(item, fade, fadeWall?)` takes `fade.walls[fadeWall]` when `RunsLayout.fadeWall` has an entry,
     memoised on room, runs and members.
   - Entries exist for members of resolved runs on **room walls**, their slot guests, and SURFACE guests whose root is
     a member.
   - The rest is the existing `applyItemFade` path. No new materials or draws.
7. **Rendering:** `inRun: false`; no run meshes in 03.
8. **Validation baseline:** the editor uses the same S and geometric baselines as the server, so severities match.

**As implemented (03c):**
- **Module:** `apps/web/src/editor/runs.ts` holds:
  - the locks (`isRunLocked`) and the generic commit guard (`changesRunContent`);
  - `deriveRunPoses`;
  - the guests the engine already carries (`runCarriedGuests`, skipped by `carryAndRelevel`);
  - the geometric baseline (`withGeometry`, memoised on the saved scene, the room and the catalogue);
  - the D10 map (`runFade`: the wall each item follows and each guest's run member), memoised on the room, the runs
    and the run-related items (review m6), so an unrelated edit never re-lays the runs.
- **03c review fixes:**
  - Server (M1): `changedCustomFurniture` drops `corners` entries naming runs absent from the submitted scene before
    comparing, so with the flag off, deleting a whole linked run still saves. The editor refuses a variant change of a
    CV3 item while the flag is off, with a notice.
  - Locked members are not dragged; one notice per gesture (m1). The toolbar hides rotate, height and mount, and drops
    the family swap for them; Replace is unavailable.
  - Delete takes everything built into or standing on a removed item, transitively, and asks first when more than the
    item goes or a run is emptied (m4, m5).
  - Guests of a selected run module stay as visible as it (m8).
- **03c phone-test fixes:**
  - Run modules (and every wall/ceiling item, 54-E) now fade *with* the wall: `applyItemFade` recompiles a material when
    its `transparent` flag flips (fade start and end only). three bakes an opaque material's alpha to 1 (`OPAQUE`), so
    before, an item stayed solid through the fade and vanished at its end. RoomShell's fade loop runs at
    `SHELL_FADE_PRIORITY` (-0.5): after the orbit controls, before the items, so both use the same frame's alpha.
  - Pinch zoom over the kitchen: a finger on a locked module no longer selects it and raises the lock notice on
    `pointerdown`; with touch that happens on a one-finger tap (≤ 10 px), never in a two-finger gesture
    (`touchGesture.ts`), and hover is not updated during one. Headless pinch bench (iPhone 13 emulation, 4× CPU
    throttle, 10 s): 123–164 store changes and 198–264 React commits → 24 and 80; main-thread script 6.0–6.5 s → 3.0 s;
    11–13 fps → 22–24 fps.
- **03c phone round 2:**
  - Every `IssueCode` has tr and en text under `editor.issues` (a window sill conflict has its own,
    `RUN_OPENING_CONFLICT_WINDOW`). A test lists the codes as `satisfies Record<IssueCode, true>`, so a new engine code
    fails typecheck until it is listed and translated.
  - Hover: only a new hover is suppressed during a pinch. R3F reports leaving once, so a skipped out had left the
    yellow hover outline on the module under the pinch's first finger until another item took the hover.
  - A finger on a locked module holds one-finger orbit rotation until it lifts, as captured (draggable) furniture
    always did. Before, a tap's few pixels of travel turned the camera, and damping carried the turn on after the lift.
    Pinch dolly and pan are unaffected.
  - The touch tracker starts over on the primary pointer (review S1). Hover-out is never gated (S2). There are
    `Draggable` locked-tap tests (S3). CameraRig's flight runs at priority -1 (N1).
  - The sun's map is no longer redrawn for view-only store changes: orbit start/end, hover, zoom limits, selection,
    notices.
- **Locks:** there is no duplicate action in the editor today. `addBundle`, and any other mutation of run content, is
  covered by the generic commit guard, so deleting is the only run edit until 05a. A run member's finish or variant
  change is not locked: it changes neither its place nor its size.
- **Share:** `SharePage` loads the server-normalised scene through `load`, which derives the same poses again.

## 9. Interior-wall runs (03d, O2)

1. **Engine: mount frame.**
   - A WALL run on `{structureId, side}` uses `interiorWallFaces(s)[side]` like a BASE run.
   - Face B's normal is the negated axis normal while its `dir` is the axis `dir`, so a member's local +X on face B is
     `−dir`. Poses come from I5 unchanged. Only handed modules would mirror, and corners on faces are `CORNER_INVALID`.
   - A blind module on a face has no corner, so it is `CORNER_MODULE_MISPLACED`.
   - The WALL top clamps to the local ceiling over the face, as in I5.
2. **Engine: one wall resolver for WALL items.**
   - `itemWallSegment(item, room, runs) → WallSegment | null`: run members take their run frame's wall (room wall or
     face); free WALL items take `walls[wallIndex]` as today.
   - `validateScene`'s WALL branch uses it for `WALL_PENETRATION`, `WALL_ITEM_DETACHED`, `WALL_TOO_SHORT` and the
     curtain rules.
   - `placedItemRotationY` returns the stored (server-normalised) `rotationY` for run members.
   - Members on faces have no `wallIndex`.
   - A guard test (like the 01a dims guard) fails on new `walls[item.wallIndex]` reads for WALL items outside the
     resolver, with an allow-list.
   - Web reads of a WALL item's wall are audited and routed through the resolver: `MeasurementOverlay`,
     `FloorPlanView`, `measure.ts`, `PlacedItemMesh` wall drag (locked) and `buildPlacedItem` (05a).
3. **Reprojection.**
   - A structure move, resize, thickness change or rotation is re-derived by `applyRunPoses`: the face follows the
     structure, and the fixed end is the axis start (the local −X end, which is the attached end for an attached
     wall).
   - A rotation by about π is `face-swapped` (§5.1); a deleted structure is `wall-missing`.
   - Both are G `RUN_DETACHED`, softened by the baseline.
4. **Openings in partitions.**
   - `structureOpenings` of the structure feed §5.4 on both faces (shared axis offsets), so a door through a partition
     conflicts on both sides.
   - The per-item frame checks already cover structure openings (`validation.ts:357-366`).
5. **Fade: interior-wall runs do not fade.**
   - D10 says modules fade **with the run's wall**. Interior walls never fade (`RoomShell.tsx:1251`: they stand inside
     the room, so there is no outside to look in from).
   - Fading the modules while their wall stays opaque would leave cabinets missing in front of a solid wall.
   - `fadeWall` therefore has no entry for face runs.
6. **Collisions.**
   - Members flush on a face touch the structure. Exact derived poses lie inside the SAT contact tolerance, so there
     is no `STRUCTURE_COLLISION`; a test covers it.
   - A T-join with a room-wall run at the attached end is reported by `ITEM_OVERLAP` (floor or `kind: 'wall'`,
     WARNING).
7. **Server, web and scope.**
   - The server needs nothing beyond the generic normalisation. `RUN_WALL_UNSUPPORTED` is removed.
   - Web: locks and rendering as in 03c.
   - There is no new scene field, so there is no new capability key.
   - The 03d tests are listed in §11.

**As implemented (03d):**
- **Engine:**
  - `RUN_WALL_UNSUPPORTED` and the layout's `unsupported` flag are gone; WALL runs on faces are laid out like BASE runs.
  - The one resolver is `itemWallSegment(item, room, layout)` (`runs/walls.ts`). `validateScene`'s WALL checks
    (penetration, detachment, too-short, curtain) use it through the item-check context.
  - `placedItemRotationY` returns a run member's own (derived) rotation.
  - `itemWalls.guard.test.ts` fails on any new direct read of an item's wall index in the engine, web or API; the
    remaining reads are allow-listed with their reason (free items only, or locked or skipped for run members).
- **Web:**
  - `itemWallOf` (`editor/runs.ts`) routes the height handle through the resolver; the wall drag stays on wall indices,
    because it never starts for a locked member.
  - `MeasurementOverlay`, `FloorPlanView` and `measure.ts` read `clearance.nearestWall`, the nearest **room** wall from
    validation, never the item's own wall, so they need no change: a face member shows its distance to the nearest
    room wall.
  - `buildPlacedItem` is 05a.
- **Seed:** `perf-kitchen.ts` adds a partition (`PERF_PARTITION`, 1.6 m, across the room 2 m from the back wall) with
  a room PATCH when it is missing, plus a base and a wall run of two modules each on its face B. The expected issues are
  unchanged (`CORNER_GAP` only).
- **Rev 2.1 (03d review m1, m4): the stored scene is the memory of every derivation** (`runMemoryOf`, carried in
  `CustomFurnitureBaseline.runPoses` and passed by the server's `normalise`):
  - only stored members vote on `face-swapped`, with their server-derived rotation. A new member never outvotes them,
    and a brand-new face run attaches, so the server derives new members' rotation and the client need not send it;
  - members of a detached run keep their stored poses, so a client cannot move them while the run is detached.
- **Seed (review n4):** the partition is found by the structure the stored partition run names, else by its size,
  never by position.
- **Guard (review n2):** it is a tripwire, not a proof: an index first copied into a local is not seen.

## 10. Performance budget

- **Render:** 03 adds 0 draws and 0 triangles. Per module ≤ 4 draws and ≤ 600 tris; the 25-module U ≤ 15k tris (02
  budget tests). Fade reuses the per-instance materials.
- **R3F smoke** on the seeded runs design: slot meshes ≤ 100; draws and tris within 1 % of the 02 baseline (same
  modules).
- **Engine:**
  - `applyRunPoses` + `layoutRuns` + `runIssues` ≤ 2 ms, and the geometric baseline pass ≤ 3 ms, for 8 runs, 60
    members and 60 guests on a desktop CI runner. This is a reported benchmark, not a gate.
  - Store memo keys: room, runs and member ids/offsets/configs.
  - `applyRunPoses` returns the same object when nothing moves.
- **Phone:** the owner checks the fade on the seeded design. The Low Power re-measurement stays in 05a.

## 11. Tests

**03a, unit and property:**
- **Schema:** the new run shape; no legacy shape; `corners`; `runOffset`.
- **Capability and filtering:** `filterSceneItems` with `corners`; `requiredSceneCapabilities` and `hasCustomFields`
  with `runOffset`.
- **Frames:** every detach reason, including `corner-moved` after `splitWall` and `deleteVertex` with **concrete
  expected poses**, and `face-swapped` on both rotation paths.
- **Poses:**
  - axis walls, a 30° wall and both `fixedEnd`s;
  - WALL top-alignment and its ceiling clamp; a raised floor;
  - unknown template keeps its pose;
  - `applyRunPoses` identity and idempotence.
- **Slot guests:** a FLOOR guest at y > 0 survives `setRoom` and moves exactly once.
- **Property tests:**
  - random rooms and offsets always give finite poses;
  - random room edits leave runs and members unchanged, delete nothing, and give poses equal to a fresh derivation.
- **Layout and ops:** gaps; ripple, refuse, close, remove-last, resize, move, snap.
- **`sweepClear`:**
  - property: after `t` no overlap; at `t − 1e-3` overlap when `|dir·axis| > 0.1` (m12);
  - the never-clears case returns `+∞`.
- **Corners:**
  - the `ok`, `angle` (80°, with and without a corner module), `reflex` and implicit cases;
  - closed forms equal the sweep where §5.3 pins them;
  - `BLIND_PULL_MIN` = 0.055.
- **Openings and codes:** every §5.4 case; every §6.2 code in its class.
- **Baseline:** keys hit and miss; `ITEM_OVERLAP` exemptions and non-exemptions, including the `wall` kind.

**03a, golden** (`runs/__golden__/*.txt`: poses in 0.1 mm, plus issues):
- straight run with a door;
- L at 90° and at 87°;
- the U with a blind corner;
- shrink overflow;
- detached;
- an 80° butt joint.

**Parity:** the editor store path and the server `evaluate` give identical poses and issues on the golden fixtures.

**03a, API suites:** `config-line-seed.e2e.ts`, `config-templates.e2e.ts`, `custom-furniture-guard.e2e.ts` and
`designs-capabilities.spec.ts` are moved to the new shape and pass (M6).

**03b, API e2e** (`keyif_cv3_e2e`, Redis 10):
- the seeded runs scene saves;
- offset client poses are stored normalised;
- a normalised non-finite pose is a 400 and nothing is written;
- a new run across a door → 400 `PLACEMENT_BLOCKED`;
- 80° with a corner module → BLOCK; 80° plain butt with clearance → saves;
- mixed lines → BLOCK;
- three runs = three placements;
- no capability header → 409; flag off → 422;
- the public share normalises and keeps runs;
- **one table-driven case per §6.3 softened code.** Each case: a room or structure PATCH, then GET shows the code as a
  WARNING and an unchanged save succeeds. The edits and their codes:
  - wall shrink → `ROOM_BOUNDARY` + `RUN_OVERFLOW`, and `CORNER_COLLISION` at the free corner;
  - lowered ceiling or dropped area over a tall unit → `VERTICAL_BOUNDARY`, `RUN_STACK_CONFLICT`;
  - raised area under a base run → `STEP_STRADDLE`;
  - door added in the span → `OPENING_FRAME_COLLISION`, `DOOR_SWING`, `RUN_OPENING_CONFLICT`;
  - window added behind a wall unit → `WALL_UNIT_OVER_WINDOW`;
  - column added → `STRUCTURE_COLLISION`;
  - wall id retired with a WALL run → `RUN_DETACHED`, `WALL_PENETRATION`;
  - corner angle changed → `CORNER_MISMATCH`, `BLIND_CORNER_CLEARANCE`;
  - shrink with START/END runs on one wall → `RUN_SPAN_OVERLAP`.
  Then the same PATCH followed by a **changed** member → BLOCK.

**03c, web:**
- **Store tests:**
  - load is not dirty;
  - `setRoom` re-derives `scene`, `past` and `future`;
  - every locked action is refused, and `commit` re-derives;
  - delete takes the guests, and the last delete removes the run and the partner's corner;
  - the fade map.
- **Other:**
  - `itemFadeAlpha` cases;
  - the R3F smoke;
  - Playwright on mobile and desktop: the back wall fades, so back-run member opacity < 1 while a free floor item
    stays at 1; the save carries the header;
  - the owner checks the fade on the phone.

**03d:**
- frames and poses on faces A and B;
- structure move, resize, thickness and π rotation; delete;
- partition door and window conflicts on both faces;
- no `STRUCTURE_COLLISION` when flush;
- `itemWallSegment` guard test;
- no fade for face runs;
- API e2e: a seeded partition with base and wall runs saves; a structure PATCH re-derives; a deletion detaches as a
  WARNING and saves;
- Playwright: a partition run renders and does not fade.

**Always:** `pnpm -r typecheck`, lint, touched suites, the 01a dims guard.

## 12. Parts, order and acceptance

| Part | Content | Acceptance |
|---|---|---|
| **03a** engine + schema | §3 schema (replace, no reader); `runs/*` §5; §6 wired into `validateScene`, including the geometric baseline and the `itemIssues` factoring; M2 hook exclusions; `corners`/`runOffset` in `customFurniture.ts`, `sceneFilter.ts`, capabilities; the four API suites and fixtures moved | §11 03a green, including the four API suites. **This changes server validation behaviour** (`validateScene` is the server validator), which is fine while the flag is off. Reviewers: code + architect re-check of ADR-03-1. |
| **03b** server + share + seed | §7 | §11 03b green; parity holds. Reviewers: code + API/security. |
| **03c** web | §8 | §11 03c green; the owner sees the fade on the phone; old-build path re-checked. Reviewers: code + web/editor. |
| **03d** interior-wall runs | §9 | §11 03d green; the owner sees a partition run. Reviewers: code + web/editor. |

Order: **03a → 03b → 03c → 03d**, with a local commit after each part. 03d needs the 03c store, locks and seed.

## 13. Deploy, rollback and flag

- **Rollback floor:** the first **deployed** commit that carries the 03a schema. An older API fails to read the strict
  new run shape. Record it in the 01a §9a `merge-base` pre-deploy check. A later field on a strict CV3 object moves the
  floor again (§3).
- **Deploys:** `infra/deploy.sh` starts api and web together, so 03b–03d may ship in one deploy while the flag is off.
  The real gate is: the flag goes on only after the 03b API **and** the 03c/03d web are live.
- **Flag: `CUSTOM_FURNITURE_ENABLED` stays off until at least 06** (m17). Until `SLOT_MISFIT`, a valid slot guest is
  quota-free and unconstrained.
- No migration and no backfill. Local dev and e2e databases with 01a-shape runs are reset or re-seeded.

## 14. Remaining owner decisions

- None blocking 03.
- **Follow-up for prioritisation:** free (non-run) wall items on interior walls (shelves, TVs). The 03d resolver makes
  this an editor feature only.

## 15. Review disposition (rev 1 → rev 2)

| Finding | Disposition |
|---|---|
| B1 room edit can still block autosave | Changed: one key-based geometric baseline under the current room for G codes and listed per-item codes (§6.3); softened codes listed; one e2e per code (§11); "never" claim narrowed to the listed codes |
| M1 run signature too coarse | Changed: the signature is removed; G uses the §6.3 key baseline (same mechanism as B1), restricted to scope items for cost |
| M2 slot guests moved twice / dropped | Changed: the hook exclusions also skip `slot` (§8.4); I6 carries all slot guests from pre-edit poses (`before`); store tests |
| M3 corner rules at non-ok angles; unlinked runs | Changed: `angle` resolves as NONE via sweep; `reflex` adds nothing; `CORNER_MISMATCH` only with a corner module or not-adjacent; implicit corners; e2e 80° both ways |
| M4 `RUN_SPAN_OVERLAP` is not structural | Changed: G; S defined as scene + catalogue only (§6.1) |
| M5 non-finite poses | Changed: guards (ok-only closed forms, degenerate walls), `RUN_DETACHED 'degenerate'` (I9), server re-parse before write → 400, property test |
| M6 03a acceptance and rollback floor | Changed: 03a acceptance includes the four API suites and states the validator change; floor = the 03a schema commit (§13) |
| m1 legacy reader | Changed: dropped; `KitchenRun` verified absent on `origin/main` f0fbe09a; databases reset |
| m2 free corner end with `length` | Changed: `length` dropped; the span follows the members; `RUN_GAP` internal only |
| m3 wall split moves END-fixed runs | Changed: `corner-moved` detach; concrete-pose split and delete tests |
| m4 face-swap path dependence | Changed: documented as intended (§5.1); both paths tested |
| m5 detached members escape overlap | Changed: the exemption is limited to derived poses in resolved runs |
| m6 missing template data | Changed: unknown type or line keeps its cached pose; the WALL top comes from the others (I5) |
| m7 share poses depend on filtering | Changed: the server normalises before `filterSceneItems`; SharePage unchanged |
| m8 `setRoom` undo wording | Changed: `applyRunPoses` inside `relevel` (scene, past, future); wording corrected |
| m9 lock list incomplete | Changed: full list, plus `applyRunPoses` at the end of `commit()` |
| m10 empty run after the last delete | Changed: `removeRun` plus the reciprocal corner removed (I8, §8.5) |
| m11 `BLIND_PULL_MIN` double count | Changed: kept at 0.055 with a corrected derivation (handle tips 0.035 + opened leaf 0.020, no double count); the CV3-02 §4 rewording is noted for CV3-02's next revision (that file is out of this task's edit scope) |
| m12 oracles and sweep test | Changed: L oracle at 90° only; `+∞` defined; property tolerance 1e-3 with an axis guard |
| m13 orphan `runOffset` | Changed: `RUN_OFFSET_ORPHAN` (S) and `hasCustomFields` includes `runOffset` |
| m14 anchor not enforced | Changed: folded into `RUN_KIND_MISMATCH`; `wallIndex` removed on BASE and face members |
| m15 deploy wording, `-v2` rule | Changed: §13 single-deploy wording and flag gate; the `-v2` rule also moves the floor for strict objects |
| m16 free WALL items vs wall runs | Changed: `ITEM_OVERLAP` `kind: 'wall'` WARNING |
| m17 flag before 06 | Changed: §13 flag stays off until at least 06 |
| m18 plan drift | Changed: CV3-00 rev 3.1 note; §3.1, §4.2 and §5.1 updated to ADR-03-1 |
| — | Rejected: none |

**Rev 2.1 (03a code review):**

| Finding | Disposition |
|---|---|
| B1 SURFACE/recess guests of members not carried | I6 extended: carried rigidly and transitively by `applyRunPoses` |
| M1 coarse G keys (span overlap, openings, corners) | `details.key` added to `issueKey` (§6.2) |
| M2 multi-item G keys block on deletion | Per-member G issues (§6.2) |
| M3 changed member keeps its WARNING | Geometric signature in the baseline keys (§6.3) |
| M4 mirrored butt joint is a false collision | Both owner assignments for `NONE` (§5.3) |
| m1 face-swap on room walls | Interior faces only (§5.1); e2e fixture rotation fixed |
| m2 slot guests of free hosts frozen | Hooks skip only slot guests of members (§8.4) |
| m3 `OPENING` predicate differs | Shared `isDoorLike` (§5.4) |
| m4, m5 test coverage | Baseline miss/hit and corner softening tests; hand-computed pose checks |
| m6 baseline tolerances | Caller options (§6.3) |
| m7, m8 | 03b notes in §7 |
