# CV3-04 — Run parts: worktop, plinth, cornice, end panels, linear cost lines

ClickUp: `z8tj1hrvff` (parent `z8tj1hrvfa`). Status: **spec rev 2.1, 2026-11-04** (rev 2.1: the 04a review fixes; see the
"As implemented (04a)" block after §4.8 and the corrected §4.3, §4.4 and §7 text).
- Rev 1 had an independent architect review ([CV3-04-architect-review.md](CV3-04-architect-review.md), approve with
  changes: M1–M6, m1–m15). All findings are applied; the disposition is in §14.
- The owner answered the rev 1 questions (below). No code has changed yet.

**Owner decisions (2026-11-04)**

| # | Decision |
|---|---|
| O1 (Q1) | Worktop corners are **butt joints**: the corner run's slab runs through, and the other slab butts into it (ADR-04-2). |
| O2 (Q3) | **No upstand / backsplash in v1.** The backsplash is a wall finish. `KitchenRun.worktop` holds `finish` only. |
| O3 (Q4) | **End panels stay modules** ("Yan panel"), and 05a auto-fill proposes them at open ends. The run closes open plinth ends with a plinth return. |
| O4 (Q5) | **The five recommended worktop finishes** at launch (§5). |
| O5 (Q2) | *Recommendation adopted; the owner may revisit:* front overhang 20 mm, sides flush (0), nothing against walls, at most 3.6 m per slab. |
| O6 (Q6) | *Recommendation adopted; the owner may revisit:* plinth and cornice take a front (kapak) colour, defaulting to the run's fronts. The cornice is off by default, per run. No light pelmet in v1. |
| O7 (2026-11-04, after the phone check) | The cornice also turns the corner and **closes the open ends of WALL runs**, like the plinth: a `CORNICE_RETURN` at each open end (same end classes: open, obtuse wall end, partition free end, L leg B; none at a corner joint or a wall-closed end), a butt return, no mitre. |

Plan: [CV3-00](CV3-00-custom-furniture-plan.md), **rev 3.2**, which records ADR-04-1 in §4.2/§4.3. The relevant
sections are:
- §4.2 and §4.3: the run renders the worktop; the finish is a **line option** stored on the run; there is no SURFACE
  product;
- §5.1: run parts;
- §5.2: worktop and plinth priced per metre;
- §8: no CSG library, and the perf budget;
- §10: the CV3-04 row.

Builds on:
- [CV3-01a](CV3-01a-contracts.md) rev 2.2;
- [CV3-01b](CV3-01b-config-tables.md) rev 2.2;
- [CV3-02](CV3-02-carcass-geometry.md) rev 2.2 and its validation;
- [CV3-03](CV3-03-run-engine.md) rev 2.1, including the "As implemented 03a–03d" blocks, and its validation.

Source: branch `feature/cv3-01a` at 3426b625.

## 1. Scope

**In:**
- Geometry derived per run, never stored:
  - a **worktop** with rectangular cutouts and butt corner joints;
  - a **plinth** with returns at open ends;
  - an optional **cornice** on WALL runs.
- The `inRun` flip on module rendering, from one engine predicate.
- `KitchenRun.worktop` and the capability `custom-furniture-v2`.
- Worktop finish options on the Renoda line.
- Validation codes, `RunPart` records ready for a cut list, and the cost `runLines`.
- Web rendering with D10 fade parity, the perf seed as code, and the tests.

**Out:**
- The editing UX (05a): toggles, finish pickers, end-panel and filler auto-fill, and the floor-plan outline. **05a
  writes `plinth` and `worktop` explicitly on every new BASE run** (m4).
- Rate cards and the estimate (05b/07).
- Recessed sinks and hobs (06, behind the `RECESS_ENABLED` go).
- Worktop bridging over freestanding-appliance gaps (06).
- A light pelmet (O6), an upstand (O2), cornices over tall units, and islands (D7).
- The flag `CUSTOM_FURNITURE_ENABLED`, which stays off until at least 06 (CV3-03 §13).

## 2. Verified current state (3426b625)

| Fact | Source |
|---|---|
| `KitchenRunSchema` is strict. It has `plinth?: {height 0.05–0.2, recess 0–0.1, finish}` and `cornice?: {height 0.02–0.2, finish}`. Nothing reads `recess`, the finishes or `cornice` yet. | `scene-schema/src/index.ts:523-544` |
| `PlacedItem.config.worktop?` exists (01a). No seed template declares the `worktop` finish kind, so the field is refused (`unknown-finish`). | `index.ts:303`; `config.ts:114-117`; the line data's `finishKinds` |
| The Renoda line's `worktop` options are empty. The data note: "04 adds its worktop entries and `worktop.*` material keys (add-only)". | `catalog-manifest/data/renoda-standard-line.v1.json` |
| Line options are add-or-hide only. Ids are unique **per kind**. `labelTr` and `labelEn` are required. Placement uses visible ids; hidden ids are forgiven only on unchanged stored items. | `configTemplates.ts:57`, `:210-245`; `config.ts:43-52`; `customFurniture.ts:262-281` |
| A failed options read becomes empty option lists in the editor catalogue (`EMPTY_OPTIONS`). | `templateCatalog.ts:62-64` |
| `inRun` decides who draws the plinth and the worktop zone: `standalone()` returns early; the L corner skips `plinth-a/b` and `worktop-a/b`; END_PANEL skips only its stub. The carcass starts at `y = plinthH`. | `carcass/parts.ts:148`, `:466-470`, `:578-587`, `:723-727`; `baseBox` `:476` |
| `carcassEnvelope` returns the reserved zones. The worktop zone is null for the wall and tall families. | `parts.ts:768-791` |
| The web plan is null (proxy box) when the revision is missing, `resolveConfig` rejects the config, or the line carcass is unknown, and also when `carcassLayout` has issues. `inRun: false` is hard-coded. Only the carcass slot casts shadows. | `ConfiguredItemMesh.tsx:47-76`, `:104-107`, `:139` |
| `runFade(...).layout` holds frames and membership only. Its key leaves out member depth, height, options, finishes and guest poses. | `apps/web/src/editor/runs.ts:156-180` |
| Run frame: a member's centre is at `F + σ(t0 + w/2)` along the wall and `depth/2` along the normal; members are never mirrored. Corner `joinerReserve` clears the owner's band, and `ownerWallMin` is the joiner-wall part of the owner's minimum. | `runs/layout.ts:58-93`; `runs/corners.ts`; `runs/types.ts:93-118` |
| D10: `fadeWall` lists only members of room-wall runs. Interior walls never fade. | `layout.ts:135-141`; `RoomShell.tsx:1249-1252` |
| `RUN_PLINTH_MISMATCH` is checked only when the run has one line. | `runs/structural.ts:109-112` |
| Geometry helpers: `facingQuad` (`extrude.ts:255`) and `mergeMeshData` (`:277`) are exported. `baseboardSegment` (`:1177`) and `baseboardCorner` (`:1239`) are private. `carcass/mesh.ts` has `boxMesh` for axis-aligned boxes. | `extrude.ts`; `carcass/mesh.ts:18` |
| `recessCutoutsByHost` has no gate of its own: it gives world-space rotated rectangles, ≤ 4 per host. The API's resolved recess depth is the gate, so it is inert while `RECESS_ENABLED` is off. | `recessPlacement.ts:61-70`, `:124-140`, `:242-264` |
| Fade: `applyItemFade` keeps a no-op `raycast`, handles the transparent flip, and calls the shadow refresh on show and hide. A selected item and its guests stay at ≥ 0.5. | `shellFade.ts:33-91`; `PlacedItemMesh.tsx:1200-1215` |
| The sun map is drawn on demand. | `Lights.tsx:106-139` |
| Cost: `summarizeCost(scene, products, room?, templates?)`. Inquiries call it without templates. The web reads configured lines only with the flag on, and the share casts the stored cost. | `cost.ts:62-126`; `messaging.service.ts:366`; `CostSheet.tsx:56-60`; `SharePage.tsx:52` |
| Capabilities: `requiredSceneCapabilities` serves three paths: the API guard, the copy gate, and the web (read-only via `missingSceneCapabilities`). | `capabilities.ts:9-26`; `designs.service.ts:482`; `sharing.service.ts:248`; `editor.api.ts:227-231`; `EditorPage.tsx:35`, `:103` |
| Issue strings: every `IssueCode` must have tr and en text, or typecheck fails. | `issues.test.ts:78-92` |
| Perf seed: 4 BASE runs (B3, B0, B1, partition PB) and 4 WALL runs (W3, W0, W1, PW). The only expected issue is `CORNER_GAP`. On the 03c phone run: 181 draws, 3182 tris, normal p10 56.8. The Low Power stress p10 of 13.2 already failed in 03. | `perf-kitchen.ts:69-76`, `:224-259`, `:288`; CV3-03-validation |

## 3. Contract (ADR-04-1): the worktop finish belongs to the run

**Problem.** A worktop is one continuous slab per run, and it is a run-wide choice (plan §3.1). 01a put a `worktop`
field on each module's config instead.

| | **A. `KitchenRun.worktop: {finish}` (chosen)** | B. member `config.worktop` |
|---|---|---|
| Model | One finish per run, like `plinth` and `cornice` | Per module; a change of finish forces a joint |
| Schema | A new field on a strict object → `custom-furniture-v2`, and the rollback floor moves | None |
| Data | Line options only | A new revision on 9 templates. Every stored member goes to `CONFIG_REVISION_RETIRED`, and 05a must bump `templateRev` |

**Decision: A.**
```ts
KitchenRunSchema += { worktop: z.object({ finish: ConfigOptionIdSchema }).strict().optional() }  // BASE runs only (O2: no upstand)
```
- **`config.worktop`** stays in the schema, unused by runs. It is reserved for a standalone module's worktop stub.
  - Plan §3.1 allows a per-module override; that does not apply to the worktop (plan rev 3.2 note).
- **Defaults.** These are fallbacks only (m4); 05a writes `worktop` and `plinth` on every new BASE run.
  - No `worktop`: the line's first visible `worktop` option. With none, the renderer key is `worktop.white-stone` and the
    cost `finish` is `null`.
  - No `plinth`: the recess is `toeRecess` and the finish is the `frontFinish` of the lowest-`t0` member that has one,
    else the slot default.
  - No `cornice`: no cornice.
- **Plinth height.** The plinth is always drawn at the line's `plinthH` (m5). `plinth.height` is only validated
  (`RUN_PLINTH_MISMATCH`), because the carcass starts at `plinthH`.
- **Finish kinds.** `plinth.finish` and `cornice.finish` name **`frontFinish`** ids of the run's line (O6).
  `worktop.finish` names a `worktop` id.

**Capability rollout (03 rule).**
1. 04a adds `'custom-furniture-v2'` to `SCENE_CAPABILITIES`. `requiredSceneCapabilities` returns `[v1, v2]` when any run
   has `worktop`, and `[v1]` for other CV3 scenes. This one change covers the API guard, the copy gate and the web.
2. The API guard is unchanged (stored ∪ submitted, 409).
3. 04c makes the web declare `[v1, v2]`.
4. Between 04a and 04c, the in-repo web knows the v2 key and opens a scene with `worktop` read-only with the reload
   message.
   - A stale pre-04 bundle does not know the key. It opens the scene editable and gets a 409 on the first save (m3).
     That is safe.
   - It cannot happen in production, because 03 and 04 deploy together.
5. **Folding `worktop` into v1 was considered and rejected (m3).** v1 has never been deployed, so it would work. v2 is
   cheap, though, and keeps the written rule credible for 05 and later.
6. **Rollback floor.** It is the first deployed commit with the 04a schema, because an older API cannot parse the
   strict run. Nothing from CV3 is deployed, so the first deploy carries 03a and 04a together. Record the commit in the
   01a §9a `merge-base` check.
7. **Flag rule.** Unchanged. `stable(run)` covers `worktop`, so changing it with the flag off is 422.

## 4. Engine (04a): `runs/parts.ts`, `runs/partsMesh.ts`, `carcass/plan.ts`

### 4.1 Output
```ts
type RunPartRole = 'WORKTOP' | 'PLINTH' | 'PLINTH_RETURN' | 'CORNICE';
interface RunPart {
  key: string;                       // `${runId}:${role}:${n}`, ordered by role then u
  runId: string; role: RunPartRole; kind: 'PANEL';
  slab: string;                      // physical piece (cut list, cost); §4.4 leg B shares the joiner's
  quad: [Vec2, Vec2, Vec2, Vec2]; y: [number, number];   // world plan quad (convex, CCW) and band, metres
  sizeMm: [number, number, number];  // bounding length × width × thickness, 0.1 mm integers
  endCutsDeci: [number, number];     // end cut angles in 0.1°, 0 = square, at low-u / high-u
  cutouts: { guestId: string; uMm: [number, number]; wMm: [number, number] }[];   // WORKTOP, piece-local 0.1 mm
  materialKey: string; finishId: string | null;
  grainAlongLength: boolean | null;  // the length axis is u, except L leg B (w), m6
  edges: { lengthA?: true; widthA?: true; widthB?: true };
}
interface RunPartsResult {
  runs: Map<string, { parts: RunPart[]; openEnds: { side: 'start' | 'end'; u: number }[] }>;
  inRun: Set<string>;                // §4.2 (M2)
  issues: PlacementIssue[];          // WORKTOP_CUTOUT_UNCUT, WORKTOP_CORNER_OPEN
}
function runParts(room, scene, layout: RunsLayout, templates: TemplateCatalog, dims?: ProductDimsMap): RunPartsResult;
function runPartsToMeshData(parts: readonly RunPart[]): Map<string /* group:materialKey */, MeshData>;
```
- The function is pure and deterministic. `layout` comes from the current scene: the same `RunsLayout` that
  `validateScene` builds. On the web it comes from the selector in §8.2, **never** from `runFade(...).layout` (M1).
- **Frame.** Coordinates are `u` along `frame.wall.dir`, `w` along the inward normal from the wall face, and world `y`.
  Face runs need no special case.
- **Units.** Lengths are rounded to even 0.1 mm. `plinth.recess` is snapped the same way, for geometry only.

### 4.2 Cells and `inRun` (M2)
- **One shared plan.** `carcass/plan.ts` gains `moduleCarcassInput(entry, productId, config)`, moved out of the web's
  `configuredModulePlan`. It resolves the pinned revision and `allowedFinishIds(..., {includeHidden: true})`, runs
  `resolveConfig`, and returns `carcassInputOf` (or `null`). It returns `null` when `lineCarcassKnown` is false. The
  web's plan calls it, so the module and the run make the same decision.
- **Zone cells.** For a `derived` member of an attached run with a non-null input, take
  `carcassLayout({...input, inRun: false})`.
  - The layout must be **feasible** (no issues). Otherwise the web draws a proxy.
  - Its `PLINTH` and `WORKTOP_STUB` parts, moved by the member's derived pose into the run frame, are the cells. This
    covers L legs A and B, dishwashers, END_PANEL (stub only at base height) and tall units (plinth only).
  - The plinth uses the line with `toeRecess := plinth.recess`.
- **`inRun` := the member produced at least one zone cell.**
  - Every other member keeps its standalone look: a proxy, a detached run, an unknown template or carcass, or an
    infeasible config.
  - The run breaks there: the neighbours' ends are closed against it (§4.3).
  - WALL members have no zones. They are never `inRun`, and that changes nothing.
- **Run adjustments to the cells:**
  - the worktop front edge gets `+ WORKTOP_FRONT_OVERHANG` (on L leg B the front is +u);
  - the worktop is `worktopT` thick;
  - the plinth is `plinthH` high and `panelT` thick.
- **Cornice cells** (WALL runs with `cornice`) are a fascia `w ∈ [D − panelT, D]` over the member's interval, at
  `y ∈ [top, top + h]`.
  - WALL_CORNER: leg A covers `u ∈ [u_c + Le − panelT, u_c + W]`; leg B covers `w ∈ [Le, D]` and faces +u.
  - The fascia is clipped to the lowest local ceiling over the cell, and a cell under 0.02 m is dropped. The members
    are top-aligned, so the run has one band.

### 4.3 Merge, gaps, ends
- **Merge.** Cells of one role merge when they share the `w` range and `y` band (within `RUN_EPS`), touch along `u`,
  and have the same finish.
- **Gaps.**
  - A gap smaller than `FILLER_RANGE[0]` (0.03 m) is **bridged** by the worktop and the plinth (m9), and (O7) by the cornice. `RUN_GAP` (`shift`)
    still warns. Two returns and a split slab in a 2 cm slot would be worse than the real install.
  - A larger gap breaks both.
  - A tall member breaks the worktop only.
  - A step in floor or depth breaks every role, with square ends.
- **End classes (M5).** An end of a plinth, worktop or (O7) cornice piece is **closed** when it is:
  - a corner joint end (§4.4);
  - against a wall continuing beyond the run end: at `u = 0` or `u = L` (within `RUN_EPS`) of a **room** wall whose
    vertex there is **not reflex and at most 90° + `CORNER_ANGLE_TOL`** (rev 2.1, 04a review mn2: at an obtuse vertex the
    square end shows a wedge, so it is open). On a face, the face end must meet another wall: the attached end of an
    attached partition, by the 03d axis rule;
  - next to another member of the run that does not merge (END_PANEL, tall, proxy);
  - within `RUN_EPS` of a checked corner partner's tall or END_PANEL member.

  Rev 2.1 (04a review MJ1, mn6): an end capped by the run's own END_PANEL (its worktop stub is the piece's last cell)
  and the end of the higher (or deeper) worktop at a floor or depth step are **banded only**: no return and no
  `openEnds` entry.

  Every other end is **open**, including the free end of a partition, an end at a reflex or obtuse vertex and the far
  end of an L leg B without a closed corner (`openEnds` entry `{side: 'legB', u, w, memberId}`, 04a review mn1). An open
  end gets:
  - a worktop ending flush (`WORKTOP_SIDE_OVERHANG` 0) with `widthA/B` banding;
  - a `PLINTH_RETURN` from the plinth's back face to the wall, flush with the outer side, `panelT` thick and `plinthH`
    high;
  - on a cornice (O7), a `CORNICE_RETURN` from the fascia's back face to the wall, `panelT` thick and as high as the
    fascia;
  - an entry in `openEnds` (05a proposes an END_PANEL module there, O3).
- **Slab length.** The worktop is split into slabs of at most `WORKTOP_MAX_PIECE`.
  - The split is greedy from the fixed end, at member boundaries, and never inside a cutout band ± `CUTOUT_JOINT_CLEAR`,
    nor where it would meet an end cut. Rev 2.1 (04a review mn5): the only exception is a stretch where **every**
    boundary within `WORKTOP_MAX_PIECE` lies in a band (several sinks side by side). The slab limit wins: the farthest
    such boundary is used and the cutout gets `WORKTOP_CUTOUT_UNCUT {reason: 'joint'}`.
  - A shared slab (§4.4) counts its leg-B length.
  - It raises no issue.
  - Plinth and cornice are not split.

### 4.4 Corners (ADR-04-2: butt joints, the owner runs through; O1)
- **Where.** At `CornerResolution`s with status `ok` or `angle` that are `checked`, when both end members have cells of
  the role. `reflex`, `not-adjacent`, a tall unit at the corner and detached runs give square ends; these are classed
  by §4.3.
- **Reach (M6).** Every extension is measured **beyond the member's own face**:
  - **Owner.** The corner-end piece extends to the **joiner wall line** and is cut along it, scribing it to the wall.
    It stops when the extension beyond its member exceeds the geometric minimum (`ownerOffsetMin`, which includes the
    blind pull; `ownerWallMin` does not) by more than `WORKTOP_CORNER_REACH`.
  - **Joiner.** The first piece extends back to the **owner boundary line** and is cut along it. The boundary is
    `w_O = D_L` (the end of L leg B), or `w_O = d_o + overhang` otherwise. It stops when that extension exceeds
    `WORKTOP_CORNER_REACH`.
  - **Can't close.** When either side cannot close, the corner stays open: square, open ends (§4.3) plus the W issue
    **`WORKTOP_CORNER_OPEN`** `{reason: 'angle' | 'gap'}`.
    - `angle` is an obtuse `angle` corner, where the joiner cut lies `−D·cot θ` ahead of its member (beyond 0.15 m at
      about 104° and above, e.g. 135°). `CORNER_GAP` does not fire there.
    - `gap` is an owner- or joiner-side offset beyond the reach.
    - 05a shows it.
- **L leg B (m6).**
  - The piece belongs to the **owner** run, so it fades with the L module under it.
  - At 85–95° its back edge is scribed along the joiner wall line too, a convex quad (about 26 mm of wedge at 95° over
    0.3 m).
  - Its length and grain axis is `w`, matching the joiner piece it shares a slab with.
  - It shares the joiner's first piece's `slab` when they abut with the same finish, top and depth.
- **Plinth and cornice.**
  - The owner strip runs to the joiner's **plinth front face** (`d_j − recess`; for the cornice, the joiner's fascia
    front). It never reaches into the toe space (m5).
  - The joiner strip is cut along the owner strip's back face.
  - The L's inner corner (leg A to leg B) uses the same rule inside the owner run.
- **Pieces cut at both ends (m7).** This happens, for example, in the middle run of a U. When the two cut lines cross
  inside the piece's `w` range, both ends fall back to square, and the corner gets `WORKTOP_CORNER_OPEN {reason:
  'angle'}`.
- **Why not a mitre.** It needs non-rectangular slabs on both sides and masons-mitre machining (O1).

### 4.5 Cutouts (by construction, no CSG)
- **Source.** `recessCutoutsByHost(scene, dims, polygon)` for hosts in `inRun`.
  - While `RECESS_ENABLED` is off, no hole is cut and a sink stands on the worktop top, which equals its host's envelope
    top.
  - 04 tests the full path with fixture dims; 06 switches it on.
  - No appliance profile or recess means no hole and no issue.
- **When a cutout is cut.** Its rotation is within `CUTOUT_ALIGN_TOL_DEG` of the run's, modulo 90°, and its run-frame
  rectangle lies inside the rectangular part of one piece, clear of end-cut regions. Otherwise there is no hole and a
  `WORKTOP_CUTOUT_UNCUT` warning: `skewed`, `joint` or `outside`.
- **Geometry (m8).** The piece is split into `u` columns at the cutout edges, and those columns into solid `w`
  intervals. The mesh emits only the **outer faces and the hole walls**, never the internal coplanar faces. Those would
  show while the run is faded.
- **Cut list.** The holes are kept in `cutouts`.

### 4.6 Mesh and budget
- **Prisms.** One prism per quad: top, bottom and outer sides via `facingQuad`. Axis-aligned prisms may use `boxMesh`.
- **Merging.** Prisms are merged with `mergeMeshData` per group and material:
  - `worktop:<key>`;
  - `plinth:<key>` (PLINTH + PLINTH_RETURN);
  - `cornice:<key>`.
- **UVs** are in run-frame metres along each piece's length axis.
- **Budget:**
  - ≤ 2 meshes per BASE run, ≤ 1 per WALL run;
  - ≤ 12 tris per prism, plus ≤ 32 per cutout (hole walls 8, top/bottom remainder ≤ 24);
  - ≤ 400 tris for a 4 m run without cutouts.

### 4.7 Constants (`runs/constants.ts`, metres)
| Constant | Value | Note |
|---|---|---|
| `WORKTOP_FRONT_OVERHANG` | 0.02 | O5 |
| `WORKTOP_SIDE_OVERHANG` | 0 | O5 |
| `WORKTOP_MAX_PIECE` | 3.6 | O5 |
| `WORKTOP_CORNER_REACH` | 0.15 | = `FILLER_RANGE[1]` |
| `CUTOUT_ALIGN_TOL_DEG` | 1 | |
| `CUTOUT_JOINT_CLEAR` | 0.05 | |

### 4.8 What the `inRun` flip changes
- **Rendering.** `ConfiguredItemMesh` passes `inRun = runParts.inRun.has(id)`. That is the predicate the run used for
  its cells, so a zone is never drawn twice and never missing (M2). `inRun` is already part of `geometryKey`.
- **Envelope, footprint, collisions, mounting, recess hosting, overlap rules and the floor relevel:** unchanged.
  - The overhang and the corner extensions are drawn only; they are no collision body.
  - Recess guests still bind to the envelope top.
  - The recess masks on host modules stay. The run worktop gets the geometric hole.
- **Part lists.** A member in a run loses `PLINTH` and `WORKTOP_STUB`, and the run parts carry them.
  - A property test: `inRun` parts equal the standalone parts minus exactly those roles, over every seed template's
    golden configs.
  - The 02 goldens are unchanged.

**As implemented (04a, rev 2.1 after the [code review](CV3-04a-code-review.md) and the architect re-check):**
- **`RunPart.frame`** `{origin, u, w, lengthAxis}`: the piece-local plan frame. `origin` is the corner of the piece's
  bounding box (lowest `u` and `w` in its run frame); `u`/`w` are the run frame's unit axes; `lengthAxis` is `w` for L leg
  B and plinth returns, else `u`. Cutout `uMm`/`wMm` are measured from `origin`.
- **`endCutsDeci`** on a `lengthAxis: 'w'` piece (L leg B) holds the back-edge scribe to the joiner wall at index 0
  (arch n3).
- **`RunOpenEnd`** is `{side: 'start' | 'end', u}` or `{side: 'legB', u, w, memberId}` (the L module; `u` its back, `w`
  the leg end).
- **Open-corner trim.** When a worktop corner stays open and the joiner's square end overlaps the owner's piece (the
  owner's front overhang), the joiner piece is shortened square just enough not to overlap; pieces at different heights
  are never trimmed.
- **Plinth and cornice corners** use the same reach rules per role (owner to the joiner strip's front face, joiner to the
  owner strip's back face) and raise no issue when they cannot close.
- **`inRun`** additionally requires the module's own layout (the line's toe recess, as it renders alone) to be buildable
  (arch n2); the run's `plinth.recess` only moves the plinth cell.
- **Holes** closer than 1 mm to the worktop's front or back edge are `outside` (review n4).
- **`RUN_PART_INVALID` baseline (review mn7):** a part finish the stored run already had (`runId:field:id`) is a WARNING
  even when the stored scene raised no issue for it (an empty run checks no finish).
- **Where the W codes come from (review mn4):** `validateScene` computes `runParts` itself unless the caller passes the
  result for the same scene (`ValidationOptions.runParts`); 04c's `runPartsFor` selector passes it, so the editor computes
  the parts once.

**As implemented (O7, cornice returns):**
- `RunPartRole` gains `CORNICE_RETURN`: at each open end of a cornice strip, a `panelT` return from the fascia's back face
  to the wall, flush with the outer side and as high as the (ceiling-clipped) fascia; on a wall corner's leg B from the
  leg's end back to the module's back (the plinth return's rule, `stripReturn`).
- The cornice's end classes are the plinth's; a closed corner joins the fascias (no return). Gaps below
  `FILLER_RANGE[0]` are now bridged by the cornice too, so a 2 cm slot never gets two returns.
- Mesh: returns merge into `cornice:<key>` (still ≤ 1 mesh per WALL run). Cost: `RunCostLine.cornice.returns`.
- O7 review: the fascia and its returns share one ceiling clip, the lowest ceiling over the whole module footprint
  (the returns reach the wall, where a ceiling frame or dropped area may be lower). `cornice.returns` is optional (a
  stored share cost from before O7 lacks it; read `?? 0`). Both `plinth` and `cornice` lines carry
  `returnsLengthM` (the summed return lengths, wall to back face) for the pricer.
- Goldens updated deliberately: `parts-wall-cornice` (one return per run at the free ends) and
  `parts-partition-free-end` (the face run's free end). The perf design's data is unchanged; its returns are derived.

## 5. Line data (04a, O4)

**Worktop options.** These entries are added to `renoda-standard-line.v1.json`. Options are add-only and the data note
allows it. No template revision is needed.

| id | labelTr | labelEn | tier | materialKey |
|---|---|---|---|---|
| `white-stone` | Beyaz taş görünümlü laminat | White stone-look laminate | 0 | `worktop.white-stone` |
| `grey-concrete` | Gri beton görünümlü laminat | Grey concrete-look laminate | 0 | `worktop.grey-concrete` |
| `oak` | Meşe laminat | Oak laminate | 0 | `worktop.oak` (grain) |
| `black-compact` | Siyah kompakt | Black compact | 1 | `worktop.black-compact` |
| `white-quartz` | Beyaz kuvars | White quartz | 2 | `worktop.white-quartz` |

**Material keys.**
- `WORKTOP_MATERIAL_KEYS` sits next to `CABINET_MATERIAL_KEYS` (`carcass/constants.ts:153`). `MaterialSlot` is not
  widened, so the module budgets are untouched.
- The web's `CABINET_MATERIALS` gets the five definitions: a flat colour and roughness, plus the shared procedural grain
  for `oak`. There are no new textures or licences.
- `cabinetLookOf` gets a `worktop` default (`materials.ts:606-631`).

**Seeding.** The options are written through the existing line PATCH of `config-line:seed` (02c rev 2.2). The e2e and
dev runs are separate (§10).

## 6. Validation

| Code | Class | When | itemIds / details |
|---|---|---|---|
| `RUN_PART_INVALID` | S | `plinth`/`worktop` on a WALL run, or `cornice` on a BASE run. Or a `plinth.finish`/`cornice.finish` that is not a **visible** `frontFinish` id of the run's line, or a `worktop.finish` that is not a visible `worktop` id. The finish checks run only when the run has one line and its catalogue entry has `lineCarcassKnown` (M3). | — ; `runId`, `reason` (`plinth-on-wall`, `worktop-on-wall`, `cornice-on-base`, `unknown-finish`), `field`, `id`; `details.key = ${reason}:${field}:${id}` |
| `WORKTOP_CUTOUT_UNCUT` | W | §4.5 | guest, host; `reason` (`skewed`, `joint`, `outside`) |
| `WORKTOP_CORNER_OPEN` | W | §4.4: a checked corner where the worktop cannot close | owner and joiner end members; `reason` (`angle`, `gap`); `details.key = reason:vertex` |

- **S class (M3).**
  - It is a BLOCK unless the stored scene has the same key; then it is a WARNING (`customFurnitureBaselineOf`).
  - An unchanged run that keeps a now-hidden finish is a WARNING.
  - A new run, or a switch to another hidden or unknown id, is a BLOCK (the id is in the key).
  - The server answers 400 `PLACEMENT_BLOCKED`. There are no new HTTP codes.
  - A room edit cannot cause it (scene and catalogue only), so autosave is unaffected.
- **W codes** come from the same `runParts` call as rendering. On the server that is `evaluate`; in the editor it is the
  §8.2 selector, whose result is passed to `validateScene` as `ValidationOptions.runParts` (rev 2.1, review mn4).
- **Empty runs (rev 2.1, review mn7):** a finish on a run without members is not checked (no line is known); the stored
  run's finishes are in the baseline, so adding the first module keeps an unchanged hidden finish a WARNING.
- **Placement.** `RUN_PART_INVALID` goes in `runStructuralIssues`. The W codes are pushed after `runIssues`.
- **No length or joint issue.** No `CUTOUT_CONFLICT` either: the CV2-09 recess rules already cover overlaps and margins
  on a host.
- **i18n in 04a (m1).** The tr and en texts for all three codes, plus their entries in `issues.test.ts`, land with the
  codes, so `pnpm -r typecheck` is green at 04a.
- **Server normalisation.** Unchanged: parts are derived and never stored.

## 7. Cost (04b): linear lines for the estimate hooks (M4)

```ts
interface RunCostLine {
  runId: string; kind: 'BASE' | 'WALL'; lineId: string;
  worktop?: { finish: string | null; lengthM: number; areaM2: number; slabs: number; joints: number;
              cornerJoints: number; cutouts: { guestId: string; categorySlug: string | null }[] };
  plinth?: { finish: string | null; lengthM: number; returns: number };
  cornice?: { finish: string | null; lengthM: number; heightM: number };
}
CostSummary += { runLines: RunCostLine[] };
summarizeCost(scene, products, room?, templates?, dims?)   // runLines only with room + templates; cutouts need dims
```
- **Slab attribution.**
  - Each physical slab is attributed to **one** run: the run whose piece key the slab carries. For an L corner, the
    leg-B piece carries the joiner piece's key, so the shared slab goes to the **joiner** run (rev 2.1, arch re-check
    n4).
  - Its bounding length (1 mm rounding) and area are counted once.
- **Counts per run:**
  - `slabs` = the slabs attributed to the run;
  - `joints` = the internal slab-to-slab joints: pairs of **abutting** slabs both attributed to the run (rev 2.1, 04b).
    This equals `max(0, slabs − 1)` for a continuous worktop; slabs separated by a tall unit or a gap do not touch, so
    they are no joint (the plain formula would count one and break the Σ property below);
  - `cornerJoints` = the butt joints at this run's owner/joiner corners where it is the **joiner**. This is a separate
    field and is never subtracted.
  - Plinth and cornice give metres; `returns` is the plinth return count.
- **Property test.** Over all runs, Σ(`joints` + `cornerJoints`) equals the count of physical piece-to-piece joints in
  the parts.
- **No price, no vendor.**
  - A run line never reaches `total`, `vendors`, inquiry flags or inquiry snapshots. Inquiries pass no `templates`, so
    `runLines` is empty there; a test checks it.
  - A detached run gives no line.
  - End panels and fillers are modules in `configuredLines`.
- **Hooks for 05b/07 (not built here):**
  - worktop per metre, by option `tier`;
  - a cutout fee by `categorySlug`;
  - a joint fee and a corner-joint fee;
  - plinth per metre and cornice per metre.

  These are evaluated on the server only (CV3-00 §5.2).
- **API.** `runLines` is added to `CostResponse` (`room.response.ts:65-77`). OpenAPI and the client are regenerated.
  The public share includes the lengths, with no prices.
- **Web types (m2).** `runLines` is read as optional (`cost.runLines ?? []`). An older API and the share's stored cost
  may lack it. 04b updates the web fixtures that build a `CostSummary`.

**As implemented (04b):**
- `summarizeCost(scene, products, room?, templates?, dims?)` returns `runLines` (engine `runs/runCost.ts`:
  `runCostLines`, `worktopJoints`). It derives the poses and calls the same `runParts` as rendering.
- Lengths are the parts' bounding lengths (1 mm); `areaM2` is the plan area of the attributed pieces (0.0001 m²);
  `heightM` is the cornice height after the ceiling clip. A run line has `worktop`/`plinth`/`cornice` only when the run
  has such parts; a detached run or a run without a known line gives no line.
- A slab goes to the run whose piece key it carries (the joiner for an L leg B sharing its slab). A joint between slabs of
  two runs is a corner joint, counted on that corner's joiner.
- The API passes the catalogue dims in `evaluate` and in the share (published products only), so cutouts name their
  guests' `categorySlug`; the inquiry snapshot copies named fields only and passes no templates.
- `CostResponse.runLines` is documented in OpenAPI (untyped objects, like the other cost lines); the client is
  regenerated. Web fixtures needed no change: none builds a `CostSummary` literal (the share's stored cost is cast and is
  read as optional in 04c).
- Perf seed code: `PERF_RUN_PARTS`, `perfWorktopIds`; `buildPerfKitchenScene` takes the line's visible worktop ids and
  refuses without `oak`/`white-quartz`; the dev seed saves with `custom-furniture-v1,custom-furniture-v2`. The dev re-seed
  itself still waits for the owner's go (§10).

**As implemented (04b review fixes, [API/security](CV3-04b-api-security-review.md), [code](CV3-04b-code-review.md)):**
- **Termination (CWE-835):** the open-corner trim bisects at most 64 times and stops when the midpoint no longer moves;
  the corner-crossing pass is capped at the number of corner plans; `splitWorktop` keeps its 64-step guard. A property
  test runs `runParts` and `summarizeCost` on kitchens scaled to 1e11 m. The room-extent cap is handled outside 04.
- **One computation:** `evaluate` derives the runs once (with the stored memory, as `validateScene`), computes
  `runParts` once and passes it to validation (`ValidationOptions.runParts`) and to the cost (`runCostLinesOf` →
  `summarizeCost(…, { runLines })`).
- **The share:** run lines come from the poses it shows (derived with the whole catalogue), with the parts of published
  modules and the cutouts of published guests only, inside a guard: on an error the share has no run lines and logs the
  error class.
- **Cutouts** follow the attributed slab (an L leg-B hole is listed with the joiner).
- **Joints** need at least 0.1 m of shared edge (`JOINT_MIN_CONTACT`): pieces meeting at a point or over a few
  centimetres at an empty corner square are no joint.
- **`RUN_PART_INVALID unknown-finish`** carries `details.lineId`, and its key is `unknown-finish:field:id@lineId`; the
  stored-finish softening is per line (`runId:lineId:field:id`, empty line for a stored run without a template member).
- **`runLines`** is optional in `CostSummary` and in the OpenAPI document (read `?? []`); `summarizeCost` always sets it.
  The editor turns it off (`{ runLines: false }`) until 04c feeds it from the `runPartsFor` selector with its dims.

## 8. Web (04c)

1. **Capability.** `SUPPORTED_SCENE_CAPABILITIES = ['custom-furniture-v1', 'custom-furniture-v2']`.
2. **One selector (M1).** `runPartsFor(room, scene, templates, dims)` in `editor/runs.ts` calls `layoutRuns` and then
   `runParts` on the **current** scene.
   - It is memoised on: `room`, `templates`, `dims`, `kitchenRuns`, every member's `config` and `runOffset`, and each
     recess guest's id, parent, position and rotation.
   - Moving a free item does not recompute it (a key test).
   - It is used in four places: `RunPartsLayer`, the `inRun` lookup in `ConfiguredItemMesh`, the CostSheet, and the
     editor's W issues.
3. **`RunPartsLayer`** is a sibling of the item loop in the Viewport. It draws one `<group>` per run and one mesh per
   `runPartsToMeshData` entry.
   - Geometry is rebuilt on the per-run JSON of the parts. Materials are rebuilt on the looks.
   - Both are disposed on change and unmount.
4. **Materials.** `createCabinetMaterial` is created per run, because fade writes opacity. Grain textures are shared
   per key. Plinth and cornice use `front.*` looks; the worktop uses `worktop.*`.
5. **D10 fade parity.**
   - Alpha is `itemFadeAlpha({anchor: 'FLOOR'}, shellFade, roomWallIndex)`, computed at priority 0, after
     `SHELL_FADE_PRIORITY`.
   - It is raised to ≥ 0.5 while a member of the run (or a guest's root in it) is selected.
   - It is applied with `applyItemFade`.
   - Face runs never fade.
   - **Known look (m10).** While a member is selected, the whole run's parts stay at ≥ 0.5 even where the neighbouring
     members fade out, so part of the worktop can seem to float. This is accepted.
6. **Shadows.** The worktop casts and receives; the plinth and cornice only receive. Geometry changes come with store
   changes, so the sun map redraws on demand; fades go through `requestLampShadowRefresh`.
7. **Picking (m11).** Run-part meshes are not raycastable, so a tap on the worktop reaches the module under it.
   - A tap on the 20 mm overhang or a corner extension has no module under it, so it falls through to the floor.
   - A surface drop there targets the floor. This is accepted and documented.
8. **`inRun`.** `configuredModulePlan` uses `moduleCarcassInput` (§4.2) and `runPartsFor(...).inRun`, replacing the
   hard-coded `false`.
9. **CostSheet (m2).** It shows `cost.runLines ?? []` only when `customFurnitureEnabled`, like `configuredLines`, as
   quantities: "Tezgah · Meşe laminat · 4,12 m · 1 ek · 2 kesim", "Baza · 6,30 m", "Korniş · 3,40 m".
10. **Share and WebView.** The share page renders the same layer. There are no new bridge messages; perf is reported
    through `perf` and `?perf=1`.

**As implemented (04c):**
- `runPartsFor(room, scene, templates, dims, memory)` (`editor/runs.ts`) and the store's `selectRunParts`: one
  derivation and one `runParts` per change, keyed on the room, catalogue, dims and run memory (by identity) and on the
  runs, the members (product, config, offset) and the members' slot and SURFACE guests (pose, parent). It feeds the
  layer, each module's `inRun` (`configuredModulePlan(…, inRun)`), `validateEditorScene` (`ValidationOptions.runParts`)
  and the CostSheet (`summarizeCost(…, { runLines })`).
- `RunPartsLayer` (a Viewport sibling of the item loop): a group per run, meshes `run-part:<runId>:<group>`, materials
  per run from `cabinetLookOf('worktop' | 'front', {materialKey, colourHex})`, fade through `itemFadeAlpha` +
  `applyItemFade` (its transparent flip recompiles), ≥ 0.5 while a member or its guest is selected, interior-face runs
  never fade, no raycast, worktop casts, plinth and cornice receive; an explicit `requestLampShadowRefresh` on geometry
  change (store changes already redraw the sun map).
- The editor declares `custom-furniture-v1,custom-furniture-v2`. The CostSheet lists run rows (flag-gated,
  `cost.runLines ?? []`); the share uses the server's cost (its run lines) and draws the layer from its own store, which
  holds the published modules only (the server's share lines count the published modules at the full-catalogue poses).
- R3F smoke (perf kitchen, six runs with plinth/oak worktop/cornice): 03 baseline 65 draws / 2784 tris; with run parts
  73 draws (+8) / 2628 tris (−156): the modules shed their zones (the dishwasher door loses its carcass mesh).

## 9. Performance budget and tests

**Budget (m14).**
- **Per run:** §4.6.
- **Modules:** unchanged at ≤ 4 draws and ≤ 600 tris; they shed 24–48 tris each in a run.
- **Perf kitchen:**
  - with plinths on all four BASE runs (PB gets the default plinth), worktops on all four, and cornices on the four WALL
    runs, that is 4 × 2 + 4 × 1 = 12 new meshes;
  - R3F smoke: draws ≤ the 03 baseline + 14, tris ≤ baseline + 400, slot meshes ≤ 100.
- **Engine:** `runParts` ≤ 1 ms for 8 runs and 60 members. This is a reported figure, not a gate.
- **Phone:** the gate is **typical use** (normal p10 ≥ 45; Low Power p50 ≥ 29 and p10 ≥ 25). A stress result (already
  failing in 03) does not block 04.

**04a, unit and property:**
- **Schema:** `worktop`; strictness; the registry returns v2 only with `worktop`.
- **Plan and `inRun` (M2):**
  - `moduleCarcassInput` parity with the web plan;
  - a rejected config or a missing revision gives a proxy, the member is not `inRun`, and the run breaks there with
    closed ends;
  - `inRun` parts are the standalone parts minus the zone roles.
- **Cells:** every seed template's zones (L legs, dishwasher, END_PANEL, tall).
- **Merge, gaps, ends:**
  - straight run → one slab;
  - a 0.02 m gap is bridged;
  - a 0.05 m gap breaks both, with returns;
  - a tall unit splits the worktop only;
  - a raised area splits everything;
  - 4.5 m → 2 slabs, the joint ≤ 3.6 m and outside the cutout band;
  - a partition free end is open (return, `openEnds`);
  - a reflex-vertex end is open;
  - an end against a non-reflex wall is closed;
  - an end at a checked corner's tall partner is closed (M5).
- **Corners:**
  - L at 90° and 87°: leg B owned by the owner, scribed, its slab shared with the joiner;
  - blind at 90° (pull gap covered);
  - NONE at 85°, 90° and 95° (`endCutsDeci`);
  - `angle` at 80°;
  - **120° and 135° → `WORKTOP_CORNER_OPEN angle`**;
  - **owner-side `CORNER_GAP` beyond reach → `WORKTOP_CORNER_OPEN gap`, no bridge** (M6);
  - reflex and not-adjacent → square;
  - a U middle run cut at both ends, including the crossing fallback (m7);
  - the plinth owner strip stops at the joiner plinth front face (m5).
- **Cornice:** the WALL_CORNER inner joint; ceiling clip; drop below 0.02 m.
- **Cutouts (fixture recess dims):**
  - aligned, including at 90° rotation;
  - skewed, joint and outside cases;
  - no internal faces (triangle count, m8).
- **Properties** (03 generators, extended with pieces cut at both ends):
  - finite;
  - no overlap within a role (SAT 1e-4);
  - every `inRun` worktop cell covered once;
  - deterministic;
  - the Σ joints identity (M4).
- **Issues:**
  - every `RUN_PART_INVALID` reason;
  - visible-only ids, with a stored hidden id a WARNING and a switch to another bad id a BLOCK;
  - no finish issue when `lineCarcassKnown` is false (M3);
  - both W codes;
  - i18n coverage (m1).
- **Goldens** (`runs/__golden__/parts-*.txt`: keys, `sizeMm`, `endCutsDeci`, cutouts, `slab`):
  - straight with a door;
  - L 90°;
  - U with a blind corner;
  - 87°;
  - 80°;
  - 135° open;
  - cutouts;
  - partition base + wall with its free end;
  - reflex end;
  - WALL with a cornice.
- **Parity:** the editor and the server `evaluate` give the same run issues on the goldens.

**04b, API e2e** (`keyif_cv3_e2e`, Redis 10). **The e2e setup seeds the worktop options itself (m15).** This is separate
from the owner-gated dev steps in §10. The cases:
- the seeded runs scene with `worktop`, `plinth` and `cornice` saves;
- `runLines` appear in save, check, GET and share;
- the inquiry snapshot has no `runLines`;
- capability:
  - `worktop` with a v1-only header → 409;
  - a stored v2 scene saved v1-only → 409;
  - v1+v2 → OK;
- flag off with a `worktop` change → 422;
- each `RUN_PART_INVALID` reason → 400;
- a stored hidden finish re-saves as a WARNING;
- a new run with a hidden finish → 400;
- the payload stays < 90 % of 192 kB;
- the perf-seed e2e issues are unchanged (`CORNER_GAP` only).

**04c, web:**
- **Unit and component:**
  - selector keys: a free-item move does not recompute; a member depth, finish or guest move does (M1);
  - layer rebuild and disposal;
  - material isolation between runs;
  - face runs do not fade;
  - the ≥ 0.5 selected rule;
  - `inRun` from the engine;
  - `runLines` optional and flag-gated (m2).
- **Playwright on mobile and desktop:**
  - meshes `run-part:<runId>:<group>` exist;
  - when the back wall fades, the back run's parts drop below opacity 1 in step with its members, while the partition
    run's parts stay at 1;
  - a tap on the worktop selects the module beneath;
  - **a tap on a corner extension or overhang selects nothing beneath it** (m11);
  - the CostSheet rows;
  - the share page renders the parts;
  - saves carry the v2 header.
- **Phone (owner):** the look of the worktop, corners, plinth and cornice; fade in sync; the typical-use perf gate with
  an overlay screenshot. Recorded in `CV3-04-validation.md`.

**Always:** `pnpm -r typecheck`, lint, the touched suites, the 01a dims guard and the 03d wall-index guard.

## 10. Perf seed (code in 04b; dev re-seed only with the owner's go)

**Code (`perf-kitchen.ts`):**
- B3, B0 and B1 get `plinth: {height: 0.10, recess: 0.05, finish: 'anthracite-matt'}` and `worktop: {finish: 'oak'}`.
- PB gets `worktop: {finish: 'white-quartz'}` and the default plinth.
- The four WALL runs get `cornice: {height: 0.06, finish: 'white-matt'}`.
- `PERF_EXPECTED_ISSUES` is unchanged.
- The builder refuses, with a clear message, when the line has no worktop options.

**e2e:** the 04b e2e setup seeds the options into `keyif_cv3_e2e` (m15). This is routine and needs no owner step.

**Dev `keyif_cv3`:** after 04c is committed, and each step only on the owner's go:
1. `config-line:seed --expect-database keyif_cv3` as a dry run, then show the plan (only worktop options added).
2. The same with `--apply`.
3. `CV3_PERF_SEED=1` to rewrite the perf design. Record its id and issues.

**Live:** with the CV3 release only (owner go, backup, `main` + `infra/deploy.sh`). Never in 04.

## 11. Parts, order and acceptance

| Part | Content | Acceptance | Reviewers |
|---|---|---|---|
| **04a** engine + schema + data | §3 schema and capability registry; `moduleCarcassInput` (§4.2); `runParts`, `partsMesh`, constants; §5 line data and material keys; §6 codes **with their tr/en strings**; carcass `inRun` property test; goldens | §9 04a green, typecheck included; the 02 and 03 goldens unchanged; architect re-check of ADR-04-1/04-2 | code + architect |
| **04b** server + cost + seed code | §7 `runLines`, slab attribution, DTO, OpenAPI and client; `evaluate` passes `dims`; web `CostSummary` fixtures; e2e options seed; §10 seed code | §9 04b green; inquiry exclusion proven | code + API/security |
| **04c** web | §8: selector, layer, materials, fade, picking, `inRun` via the shared plan, v2 declaration, CostSheet rows | §9 04c green; then the §10 dev steps with the owner's go; the owner's phone check | code + web/editor |

- Order: **04a → 04b → 04c**, with a local commit after each part.
- 04a and 04b are never deployed without 04c (the flag is off, and there is no deploy without the owner).

## 12. Deploy, rollback, flag

- **Rollback floor:** the first deployed commit with the 04a schema, shared with 03a (§3). Record it in the 01a §9a
  check.
- **Deploy:** api and web go together (`infra/deploy.sh:37`).
- **Flag:** on only after 06.
- **Migrations:** none.
- **Data:** add-only line options. No template revision.

## 13. Owner questions

None open. Answers are in the header (O1–O6). O5 and O6 are adopted recommendations the owner may revisit; changing
them is a constant or default change, not a schema change.

Still deferred to 06: worktop over freestanding-appliance gaps (an explicit "appliance gap" member rather than guessing
from gaps).

## 14. Review disposition (rev 1 → rev 2)

| Finding | Disposition |
|---|---|
| M1 stale `runFade` layout | Accepted: one memoised `runPartsFor` selector on the current scene, used by the layer, `inRun`, the CostSheet and the W issues; key tests (§8.2, §9) |
| M2 `inRun` vs the proxy path | Accepted: `moduleCarcassInput` moved into the engine and shared with the web; `inRun` := produced ≥ 1 zone cell from a feasible layout; proxy test (§4.2) |
| M3 hidden finishes, coarse key, empty options | Accepted: visible ids only, stored baseline forgives; the id in `details.key`; checks only with `lineCarcassKnown` (§6) |
| M4 negative joints, slab attribution | Accepted: `joints = max(0, slabs − 1)`, a separate `cornerJoints`; each slab attributed to the run with its longest piece; Σ property test (§7). *Superseded by rev 2.1 §7: joints are abutting slab pairs, a slab goes to the run whose piece key it carries.* |
| M5 wall-end classes | Accepted: closed only at a non-reflex room vertex or where a face end meets a wall; partition free ends and reflex ends are open; a tall partner at a checked corner closes; goldens (§4.3) |
| M6 obtuse reach, unbounded owner | Accepted: reach measured beyond the member face on both sides; owner capped at `ownerWallMin` + reach; new W `WORKTOP_CORNER_OPEN` (`angle`/`gap`); 120°/135°/owner-gap tests (§4.4) |
| m1 i18n in 04a | Accepted (§6, §11) |
| m2 optional `runLines`, flag-gated | Accepted (§7, §8.9) |
| m3 stale bundle, v1 fold | Accepted: stale-bundle 409 path documented; folding into v1 considered and rejected per the reviewer's advice (§3) |
| m4 default drift | Accepted: 05a writes `worktop`/`plinth` explicitly; defaults are fallbacks (§1, §3) |
| m5 plinth corner face, plinth height | Accepted: owner strip to the joiner plinth front face; plinth drawn at `plinthH` (§3, §4.4) |
| m6 leg-B scribe and grain | Accepted (§4.4, §4.1) |
| m7 pieces cut at both ends | Accepted: square fallback + `WORKTOP_CORNER_OPEN`; in the property generator (§4.4, §9) |
| m8 internal faces | Accepted: outer faces and hole walls only; budget ≤ 32 per cutout (§4.5, §4.6) |
| m9 small gaps | Accepted: gaps < 0.03 m bridged by worktop **and** plinth (a 2 cm slot with two returns is worse); `RUN_GAP` still warns (§4.3). O7: the cornice is bridged too |
| m10 floating parts while selected | Accepted as documented behaviour (§8.5) |
| m11 tap-through on overhang | Accepted as documented behaviour + Playwright case (§8.7, §9) |
| m12 line refs | Accepted: §2 corrected; `boxMesh` noted |
| m13 `labelEn` | Accepted (§5) |
| m14 perf claims | Accepted: PB default plinth counted; typical-use gate only (§9) |
| m15 e2e options seed | Accepted: e2e setup seeds options, separate from the owner-gated dev steps (§10) |
| — | Rejected: none. One extension: m9 also bridges the plinth, with the reason above. |

**Counts:** 21 findings (6 Major, 15 minor). All 21 accepted, none rejected. m10 and m11 are accepted as documented
behaviour; m9 is accepted with a small extension.
