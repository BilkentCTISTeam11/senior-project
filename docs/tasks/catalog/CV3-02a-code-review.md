# CV3-02a — Independent code review

Reviewer: independent code-review sub-agent, 2026-10-30. Subject: `git diff e63e0ea..857d59d` on `feature/cv3-01a`
(a290462 scene engine, 69e1eec freeze migration, 857d59d API). Checked against
[CV3-02-carcass-geometry.md](CV3-02-carcass-geometry.md) rev 2 (§3–§8, §11 data) and
[CV3-02-architect-review.md](CV3-02-architect-review.md). The implementer's numbered deviation list is not in the repo, so
deviations are judged from what the code and commit messages show.

## Verdict: APPROVE WITH CHANGES

The engine is in good shape. The Part model is pure and deterministic, and every size is in exact integer 0.1 mm. Fronts and gaps
add up exactly, keys are stable and the envelope contract is applied consistently. The registry, feasibility and the
runtime `infeasible` reason form one coherent chain. The freeze trigger follows house style. One bug must be fixed
before merge: the server's template catalogue never reads the line carcass, so the API/editor parity that §8 asks for
does not hold, and the parity e2e passes only because the test line uses the engine defaults. Fix the four MAJOR data
and geometry items before 02c seeds immutable revisions. After that, fixing them needs new revisions plus migrating
placed configs.

### Evidence (run by the reviewer)
- `packages/scene-engine`: `vitest run`: **45 files, 777 tests passed**; `tsc --noEmit` clean.
- `apps/api`: `vitest run src/rooms/designs-capabilities.spec.ts src/config-lines`: **2 files, 42 tests passed**.
- `apps/api` e2e on `keyif_cv3_e2e` (migrated up to `20261030140000_cv3_carcass_freeze`), Redis DB 10:
  `test/config-lines.e2e.ts test/config-templates.e2e.ts`: **2 files, 29 tests passed**.
- Migration chain (`test:migration-chain`) not run by the reviewer.
- Scratch probes against the real generators (scratchpad only):
  - **0 overlapping panels** in any configuration: every template × {min, standards, max} × the full declared option
    cross-product × {bar, knob, gola} × {standalone, in run}.
  - **Every on-step size** of all 16 templates × all declared values is feasible: 5,334 configs, 0 infeasible.
  - Maximum module 216 triangles (glass `ust-dolap` 0.8 × 0.36).
  - Feasibility cost: 16 templates in 2.6 ms; 40,000 tall layouts in 52 ms.
  - Coordinate dumps checked for alt-dolap 0.8, the L corner, the blind corner 1.0, fırın altı, fırın boy 2.10,
    buzdolabı boy 2.30, boy dolap 2.30, üst dolap 0.90, köşe üst and gola. The findings below quote them.

### What is good
- Exact arithmetic is enforced by construction. `cells()` gives the remainder to the last front, and `box()` moves an
  odd unit into the high-side gap, so every size is even and every centre is an integer. The tests assert it for every
  configuration.
- The envelope contract (§3) is applied consistently:
  - Base: 0.10 plinth zone + 0.72 carcass + 0.04 worktop zone.
  - Depth: carcass 0.58 + front 0.018 + gap 0.002.
  - In a run, nothing is drawn in the plinth or worktop zone, and handles stay ≤ `HANDLE_OVERHANG_MAX`.
- The edge test "panels fill the envelope exactly" is a strong invariant.
- Generator choice by (moduleType, first slot kind), with `CARCASS_VARIANT_OPTIONS`, makes "a key the generator does
  not read" a write-time error rather than a silently ignored option. This is stricter than the spec, and correctly so.
- Feasibility is checked for both bar and gola, because gola lowers the fronts. The first-failure report, with its
  combination in `details.infeasible`, is very usable for admins.
- The freeze trigger:
  - Matches house style: `SET LOCAL` timeouts, `23514` with named constraints, a reviewed rollback, and the documented
    rollback order with the 01b templates rollback.
  - Is scoped with `UPDATE OF status, carcass_defaults`, so it does not interfere with the 01b owner trigger.
  - Gets jsonb key-order-insensitive comparison for free.
  - Has eleven chain cases covering it.
- The budget tests cover the full cross-product, and the per-template maxima are pinned.

---

## Findings

### 1. BLOCKING — The server template catalogue ignores the line carcass, so the parity test passes vacuously
- **Where:**
  - `apps/api/src/rooms/designs.service.ts:628-631`: `templateCatalogFor` selects lines with
    `select: { id: true, options: true }`.
  - `packages/scene-engine/src/templateCatalog.ts:72` then fills `lineCarcass` from
    `lineCarcassOf(undefined)` (the engine defaults).
  - The editor builds its catalogue from `/config-lines/:id/options`, which does carry `carcassDefaults`.
- **Why it matters:** for any line whose carcass differs from `CARCASS_DEFAULTS` (another plinth, panel or worktop
  thickness), `configuredItemProblem` → `resolveConfig` runs feasibility with different carcasses on the two sides.
  The server's save/check can accept a config that the editor blocks, or refuse one that it allows. That breaks the
  CV3-01b "same rows, same builder" rule and §8 "Parity test web/API".
- **Why the test misses it:** the parity e2e (`apps/api/test/config-templates.e2e.ts:313-318`) uses a line whose six
  values equal the engine defaults, so the server side reads defaults and still matches. The never-null default fill
  (finding 13) is what hides the bug.
- **Fix:**
  1. Add `carcassDefaults: true` to that `select`.
  2. Make the parity e2e use a non-default line (for example `plinthH: 0.12`, like the web unit test).
  3. Add an infeasible-on-both-sides case that only fails with that carcass. For example: a BASE module with
     `shelves: 2` whose shelf pitch fails at plinthH 0.30 but passes at 0.10. Assert the server answers 422 and the
     web view answers BLOCK.

### 2. MAJOR — TALL fronts: a single full-height door per column (open question) → use stacked doors
- **Where:** `packages/scene-engine/src/carcass/parts.ts:578-584` (`tall` calls `doors()` over `[c.y0, c.y1]`).
- **What the probe shows:** a 2.30 `boy-dolap` gets one door of 2.197 × 0.597 m.
- **Why it matters:** Turkish fitted kitchens build tall units ("boy dolabı" / "kiler") with stacked doors. The usual
  split is a lower door up to the wall-unit line and an upper door aligned with the wall units:
  - It reads as one line with the wall cabinets.
  - It keeps door height at ≤ about 1.40 m. Taller 18 mm MDF or lacquered fronts warp, and need 4–5 hinges.
  - It matches how `tallOven` already places its upper door at about 1.415.
- The engine also has no maximum front height, so nothing stops a 2.2 m door.
- **Fix (geometry, before 02c):**
  1. Split TALL columns into two rows at `wallUnitBottom − plinth-relative gap`, i.e. the lower front ends about
     1.45 m from the floor. This needs no new key, since `wallUnitBottom` is a frozen line constant.
  2. Optional: add a well-known `doorRows` (1|2, default 2) if the owner wants a full-height option.
  3. Add a `FRONT_MAX_H` (about 1.40 m) feasibility rule (`front-height`) so a later line cannot seed 2 m doors.
  4. Handles: lower door `top`, upper door `bottom`.

### 3. MAJOR — Integrated fridge: two fronts that cover the top compartment, and a split that can leave the niche
- **Where:**
  - `parts.ts:607-629` (`tallFridge`).
  - `options.ts:178` (`fridgeSplit` range 300–2000).
  - Data `renoda-standard-line.v1.json:632` (`fridgeSplit` 700–1000).
- **What the probe shows (2.30):**
  - door-1 runs 0.1015–0.8193.
  - door-2 runs **0.8208–2.2984 (1.48 m)**, past the divider at 1.898–1.916. The upper front therefore covers both the
    fridge door and the 0.38 m storage space above it.
  - With door-on-door fittings the fridge door slides relative to the front, so one front cannot also close a fixed
    compartment.
  - `fridgeSplit: 1950` and `2000` produce **no issue**. The split lands above the niche and the "freezer" front
    covers the whole fridge.
  - `hinge` is refused on `tall-fridge` (`CARCASS_VARIANT_OPTIONS`), so a fridge at the right end of a run cannot open
    to the right.
- **Fix:**
  1. Three fronts: freezer `[c.y0, split]`, fridge `[split, dividerBottom]`, top door `[dividerBottom, c.y1]`
     (covering the divider). The upper two follow the stacked-door rule of finding 2.
  2. Feasibility: refuse a split outside `[c.y0 + FRONT_MIN_H, dividerBottom − FRONT_MIN_H]`, reason `niche`.
  3. Narrow the registry range to something like 500–1300.
  4. Allow `hinge` on `tall-fridge`.
- New golden entries follow.

### 4. MAJOR — Line data: the SINK slot without HOB, and shelf counts squeezed by the cross-product rule (open questions)
- **SINK slot (`renoda-standard-line.v1.json:169ff`, `evye-alti`):** CV3-00 §4.1 (line 115) says slots are for front
  built-ins, and that sinks and hobs use the CV2-09 recess metadata. The `SlotKindSchema` comment says the same. A
  SINK slot on evye altı opens a second binding path for sinks (a slot guest) next to the recess path. Meanwhile no
  template has a HOB slot, although fırın altı + hob is the most common Turkish layout. Pick one model before seeding:
  - (a) Drop the SINK slot. Sinks and hobs bind by recess, as the plan says. Recommended: the BASE_SINK generator does
    not need the slot.
  - (b) Keep SINK and add HOB slots (`ocak` exists) on `firin-alti` and `alt-dolap` (0.60–0.90), with the slot meaning
    "recess binding". Document this in 01b/06.
- **Shelf counts (`ust-dolap`, `acik-raf`, `kor-kose-alt`):**
  - The write-time check takes the full cross-product of sizes × values. One `ust-dolap` covers 0.36–0.90, so shelves
    are capped at 0–1 by the 0.36 height. A 0.90 wall unit with one shelf has a 0.42 m pitch, which is not what a
    Turkish kitchen ships (usually 2).
  - `kor-kose-alt` declares no `shelves`, so it is an empty box.
  - `acik-raf` is limited to 1 shelf (the spec said 1–2).
- **The 0.12 m minimum pitch itself is fine** as a hard floor. The problem is the data shape.
- **Fix, either:**
  - split `ust-dolap` into a low template (0.36/0.54, shelves 0–1) and a high one (0.72/0.90, shelves 0–2); or
  - make `shelves`, when undeclared, auto by height (about one per 0.30 m of clear height), as `doors` already is.

  Also declare `shelves: [0, 1]` default 1 on `kor-kose-alt`.

### 5. MAJOR — Tall/wall top lines do not align, and the steps cannot reach them
- **Where:** data `boy-dolap`, `firin-boy`, `buzdolabi-boy`: height 2.10–2.30, `step: 0.1`.
- **The mismatch:**
  - Wall units hang at `wallUnitBottom` 1.45 with heights 0.72/0.90, so their tops are at **2.17 / 2.35**.
  - No tall height can reach either top, so the classic flush top line of a fitted kitchen is impossible.
  - This was the architect's F1.6 check. Spec rev 2 kept 2.10/2.20/2.30 without reconciling it.
- **Fix (data):** `step: 0.01` with standards `[2.10, 2.17, 2.20, 2.30, 2.35]` (max 2.35), or change the wall heights.
  Confirm with the owner. Do it before 02c seeds revision 1.

### 6. MINOR — L corner (base and wall): a notch at the inner corner, a missing gola rail on leg B, wrong edge banding on the B-leg panels
- **Where:** `parts.ts:491-519`.
- **Notch:** with Le = 6000 (Le is the leg's envelope depth in 0.1 mm units), door-a starts at x = 1515 and door-b at
  z = 1515. Each sits in its own plane: door-a at z 1320–1500, door-b at x 1320–1500. That leaves an empty
  19.5 × 19.5 mm square over the full door height where the two leaves should meet, which shows as a dark slot.
  **Fix:** start door-a at `xL + Le − fT + eg`, so it laps over door-b's edge as a real bi-fold pair does.
- **Gola:** door-b is lowered by `GOLA_H`, but the gola rail is drawn only along leg A (`:518`).
  **Fix:** add `gola-rail-b` along leg B.
- **Edge banding:** `bottom-b` and `top-b` (thickness y → length X, width Z) get `FRONT_EDGE = {lengthA}`. That is the
  edge along X at high Z, against side-b. Their visible front edge runs along Z at high X, i.e. `widthA`.
  **Fix:** pass `{ widthA: true }` for the B-leg bottom and top. Also consider grain along Z for them.

### 7. MINOR — The oven fronts leave the oven shelf edge visible
- **Where:** `parts.ts:467-471` (`baseOven`) and `:596` (`tallOven`).
- **What the probe shows:** the drawer or fixed front ends at `shelfTop − pT − eg`, giving fırın altı a front top at
  0.2055 and the shelf at 0.207–0.225. That leaves a 19.5 mm carcass strip between the front and the oven. The tall
  oven has the same strip at 0.8005 / 0.802–0.82. The door above the tall oven niche does cover its divider, so the
  two sides are also inconsistent.
- **Why it matters:** fronts normally cover the shelf edge, and the oven fascia starts at the shelf top.
- **Fix:** end the front at `shelfTop − eg` (respectively `nicheBottom − eg`). The fırın altı drawer then grows from
  0.104 to about 0.122, which is also more realistic. Update the golden entries.

### 8. MINOR — Blind corner: a blind part below the run depth needs a pull-out rule for 03
- **Where:** `parts.ts:537` (`blind = clamp(W − 0.60, 0.55, 0.60)`).
- **The problem:** at W = 1.00 the blind panel is 0.55, but the perpendicular run's fronts stand 0.60 from the wall.
  Plus about 0.03 of handle and swing, the first 5–8 cm of the door is behind the neighbour's fronts and cannot open,
  unless the module is pulled away from the corner wall.
- **Fix:** either:
  - raise `BLIND_PART.min` to `BASE_LEG_DEPTH + 0.05`; or
  - record in §3 / `carcassEnvelope` a minimum corner offset of `BASE_LEG_DEPTH + 0.05 − blind` that 03
    `resolveCorner` must apply. Add a test that pins the number.

### 9. MINOR — No envelope-containment check, and line constants are only bounded by the schema
- **Where:**
  - `parts.ts:185-220`: `Builder.box` only refuses an extent ≤ 0.
  - `ConfigLineCarcassDefaultsSchema` allows `panelT`/`backT` = 0 and `toeRecess` up to 0.3 at any depth.
  - `evenUnits(line.panelT)` silently turns 0.0185 into 0.0186.
- **What the probe shows:** a BASE at depth 0.30 with `toeRecess: 0.3` (both schema-legal) gives a plinth centred at
  z = −1590, behind the −1500 envelope back, with **no issue**.
- **Fix:**
  - In `box()`, refuse a PANEL outside `carcassEnvelope` with `envelope`. Hardware stays exempt up to
    `HANDLE_OVERHANG_MAX`.
  - Refuse line constants that are not even 0.1 mm values, and add sane minimums (panelT ≥ 0.008, backT ≥ 0.003).
  - Run `checkTemplatesFeasible` also when a template-less DRAFT line leaves DRAFT, or validate the carcass against a
    reference module.

### 10. MINOR — Write-time check: enumerate every on-step size (open question "stricter write-time sizes")
- **Where:** `feasibility.ts:69-70, 80-110` (sizes = min, standards, max, default only).
- **Why:** the probe shows a full on-step sweep of the whole Renoda line is 5,334 configurations, and layouts cost
  about 1.3 µs each. Checking every on-step size at write time, falling back to standards only when over
  `FEASIBILITY_COMBINATIONS_MAX`, would make the runtime `infeasible` rejection unreachable for any revision the API
  accepted. Admins see problems at authoring time instead of users seeing them at placement.
- Recommended. It costs milliseconds.

### 11. MINOR — DRAFT carcass change vs concurrent template/revision writes, and soft-deleted templates
- **Race:**
  - `createTemplate` (`config-lines.service.ts:408`) and `createRevision` (`:454-467`) read the line carcass outside
    any lock.
  - `updateLine` re-checks only the templates committed when it runs (`checkTemplatesFeasible`, `:526-542`).
  - So on a DRAFT line, a template written concurrently with a carcass PATCH can end up infeasible against the new
    carcass.
  - **Fix:** take `SELECT … FOR SHARE` on the line row inside the template/revision write transaction and re-read the
    carcass there. `updateLine` already holds the row via compare-and-set.
- **Soft-deleted templates:**
  - `checkTemplatesFeasible` uses `where: { lineId }` (`:532`), so soft-deleted template products can block a carcass
    change.
  - **Fix:** add `product: { deletedAt: null }`.

### 12. MINOR — Gola realism gaps (bounded to the visuals)
- `baseDrawer` draws one top rail only (`parts.ts:454`), so drawers 2..n have no grip channel. Real gola drawer units
  have mid C-profiles.
- `tallOven` drawers and the tall doors get neither a handle nor a channel with gola.
- The base front rail stays visible above the lowered door.
- **Fix:** add mid-rail gola profiles between drawer rows (hardware, handle slot). On TALL with gola, use a vertical
  profile or document push-to-open as for wall units.
- Low priority, but it changes golden lists, so do it before 02c if at all.

### 13. MINOR — `lineCarcass` is never null, so a failed read silently renders default geometry
- **Where:** `templateCatalog.ts:94`, `constants.ts:42-45`, and the web test "options read fails → defaults".
- **Why it matters:** never-null is convenient. But a failed `/config-lines/:id/options` read, and the server bug in
  finding 1, both turn into a wrong carcass rather than a visible fallback. For a non-default line, 02b would draw a
  plausible but wrong module.
- **Fix:** keep the type non-null but add `lineCarcassKnown: boolean`. Alternatively, store `null` only when the line
  row was absent from the reads. Have 02b use the proxy, and have `configuredItemProblem` skip feasibility (warn), when
  it is not known.

### 14. MINOR — Hard-coded corner leg depths and FILLER/END_PANEL thresholds (deviations, accepted with a note)
- **Where:** `constants.ts:80-81` (`BASE_LEG_DEPTH` 0.60, `WALL_LEG_DEPTH` 0.35) and `constants.ts:111`
  (`FLOOR_TALL_MIN_HEIGHT` 1.2).
- **Leg depths:** spec §3 says the leg carcass depth "comes from the line (`baseDepth`)". The line has no such key,
  so these are engine constants pinned by the goldens. That is fine for the Renoda line. Record in the spec that a
  line with other depths needs a new carcass key, or a single-value declared option `legDepth`, before it is seeded.
- **Height threshold:** the 1.2 m threshold for FILLER/END_PANEL is a reasonable classifier. Document it in §3.

### 15. MINOR — Test maintainability
- **Golden snapshot:** `golden.test.ts.snap` (137 KB, one line per Part) is acceptable. The format is line-oriented
  and diffs well. Consider `toMatchFileSnapshot` per template (`__golden__/<seedKey>.txt`), so a geometry change shows
  as a diff scoped to the templates it touches, and a reviewer can read one module's lists in isolation.
- **Pinned maxima:** `mesh.test.ts` "the per-template maxima are pinned" depends on the preceding `it.each` filling
  `maxima`. Run alone (`-t`, `.only`), it snapshots `{}` and fails or overwrites. **Fix:** compute the maxima inside
  that test, or pin them per template inside the `it.each`.

---

## Notes on the points asked (no further finding)
- **Part fields (deviations 6/7):**
  - Fixed length/width axes per `thicknessAxis` with `grainAlongLength` are sound for a cut list, and documented in
    the `parts.ts` header. CV3-10 should normalise rows to (grain length, cross width) and must not assume
    length ≥ width (a plinth is 1000 × 8000).
  - Even-unit rounding is sound. The odd 0.1 mm goes to the high-side gap, and `EDGE_GAP` is 15 units, so fronts
    start on odd coordinates by design.
  - Grain choices are right: sides, doors and drawer fronts vertical; shelves, bottoms, the worktop stub, plinth and
    glass rails horizontal. The edges match the panels except for the B-leg panels (finding 6).
- **Doors by width (auto):** one door ≤ 0.60, two above. Matches Turkish practice and removes the 0.30-double /
  1.20-single combinations. Accepted. Note that a 0.60 base cannot have two doors, which is fine.
- **Registry and resolveConfig coherence:**
  - The write-time registry and feasibility run after the existing payload rules. Runtime adds `carcass.<reason>` /
    `infeasible` only after range checks pass.
  - `carcass: null` is used only by the admin default-size check, which runs full feasibility right after.
  - Checking gola at runtime even when the item has a bar handle is conservative but consistent with write time.
- **Freeze rule:** service and trigger agree.
  - The service runs `CONFIG_LINE_PUBLISHED` before the carcass check; the "leave DRAFT needs six keys" check uses
    the merged value; carcass and status changing in one PATCH works on both sides.
  - The DRAFT re-check of every template's **current** revision is enough, since DRAFT lines are not placeable and a
    line never returns to DRAFT.
- **Mesh:**
  - `boxMesh` gives flat outward normals; the winding is verified by test. UVs are metres, and U follows the grain on
    every face that contains it. Each face's UV origin is at its own corner, which is fine for 512² procedural grain.
  - `partsToMeshData` emits ≤ 4 non-empty slots and skips invisible parts.
  - Budgets have wide headroom: 216 per module, 2,904 triangles / 72 meshes for the 25-module U.
- **Line data realism:**
  - Base 0.86/0.60, wall 0.35, carcass 0.72, plinth 0.10 with a 5 cm toe recess, the 0.595 oven niche, the 1.78
    fridge niche and dishwasher 0.45/0.60: all realistic for Turkey.
  - 1 cm width steps are right for made-to-measure work.
  - `worktop: []` is fine for 02a. Nothing renders a worktop finish (the standalone stub uses the carcass slot), no
    template declares `worktop`, and options are add-only, so 04 can add its worktop entries and `worktop.*` material
    keys later without a new line. Say so in the data `note`.
