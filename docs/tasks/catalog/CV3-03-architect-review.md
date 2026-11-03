# CV3-03 run engine: independent architect review

Spec: `CV3-03-run-engine.md` rev 1 (2026-11-03). Code verified on `feature/cv3-01a` at 746a4097, plus `origin/main`
(f0fbe09a). Reviewer: architect sub-agent. Read-only review: no code, spec, DB or e2e was touched.

**Verdict: approve with changes.** ADR-03-1 is the right shape. Frame-independent stored fields, derived and cached
poses, and server normalisation are simpler and more robust than the plan's write-back reflow, and the old-client and
capability story holds. The spec still needs fixes before 03a starts:
- one Blocking hole: existing per-item BLOCKs are not softened, so a room edit can still refuse autosave;
- six Major points: the coarse G "changed" rule, slot guests in the room-edit hooks, the corner rules at non-ok
  angles and for unlinked runs, the class of `RUN_SPAN_OVERLAP`, non-finite poses, and the 03a acceptance and
  rollback floor.

None of these needs a different architecture.

## Findings

### Blocking

**B1. A room edit can still block autosave.** Existing per-item BLOCKs on run members are not softened.
- The spec says a room edit "never turns autosave into a refusal" (§6.1) and softens only `ROOM_BOUNDARY` for
  `RUN_OVERFLOW` members (§6.3.4).
- `validateScene` will run every existing per-item BLOCK on the derived poses, and none of them has a baseline:
  - `VERTICAL_BOUNDARY` (`validation.ts:479-490`): a lowered ceiling or dropped area over a 2.17 m tall unit;
  - `STEP_STRADDLE` (`:491-500`): a raised area drawn under a base run;
  - `OPENING_FRAME_COLLISION` (`:615-621`) and `DOOR_SWING` (`:640-650`): a door added on the run's wall. §5.4 says
    explicitly that these "stay unchanged";
  - `STRUCTURE_COLLISION` (`:624-635`): a column added in the run;
  - `ROOM_BOUNDARY` from causes other than overflow: a reflex vertex inserted inside the span, or a corner box that
    crosses the next wall after an angle change.
- Free furniture has the same behaviour today, but there the user can drag the item away. In 03c run members are
  **locked** (§8.3), and deleting one turns the run into "changed" (M1). The user then has no way to make the design
  saveable, and every autosave fails with 400 `PLACEMENT_BLOCKED` (`designs.service.ts:303-310`).
- The planned e2e test "PATCH shrink → unchanged save succeeds" (§10) passes only because it exercises
  `ROOM_BOUNDARY`.
- **Fix:** replace the single `ROOM_BOUNDARY` exemption with one key-based geometric baseline (see M1):
  1. Validate the stored scene under the **current** room, after `applyRunPoses`. Do it only for run members and their
     slot and surface guests: `runIssues` plus the per-item checks listed above.
  2. Collect those issue keys (the existing `issueKey`: code, itemIds, runId, reason).
  3. A run-member issue whose key is in that set is a WARNING; a new key stays a BLOCK.
- List the softened codes explicitly in §6.3, add one e2e test per code (door added, ceiling lowered, column added),
  and drop the "never" sentence until those tests exist.

### Major

**M1. The per-run "changed" signature for G is too coarse.**
- §6.1 turns every G issue of a run into a BLOCK once the run signature changes.
- The signature includes every member, so these actions all refuse autosave:
  - deleting an unrelated member (allowed in 03c, §8.3);
  - changing one module's finish (05a);
  - a variant change.
- The trigger only has to follow a room edit that already produced a G WARNING (a door, a shrink). The S class
  already uses the precise mechanism: issue keys from `customFurnitureBaselineOf` (`customFurniture.ts:38-39`,
  `:172-195`).
- **Fix:** G becomes "BLOCK unless the key is in the stored scene's geometric baseline under the current room". This is
  the B1 baseline, so B1 and M1 are one mechanism, and the run signature is no longer needed for severity.
- If the signature stays anyway, define the corner case: a corner issue counts as changed when either run changed.
- **Cost:** keep the baseline pass restricted (runs plus member per-item checks). Re-running the whole `validateScene`
  on the stored scene would double the O(n²) floor-pair and walkway work on every save.

**M2. Slot guests are moved twice, or dropped to the floor, by the room-edit hooks.**
- `reprojectWallItems` (`wallReproject.ts:169`), `repairDetachedWallItems` (`:264`) and `pinFixedItems`
  (`mountRules.ts:114`) skip only `item.runId`.
- The `setRoom` floor relevel sets `y = floorElevationAt` for every FLOOR item (`editor.store.ts:2970-2983`).
- A slot guest has `slot` and no `runId` (§6.2 `SLOT_GUEST_IN_RUN`). So:
  - a dishwasher guest against the wall is first reprojected proportionally along the wall, then carried again by I6;
  - a FLOOR guest raised inside a tall unit, such as an oven, is snapped to the floor;
  - on `load`, a WALL-anchored guest gets "repaired" flush to the wall.
- I6 computes `guestCached` after those moves, not from the pre-edit scene.
- **Fix:** in the 03 engine change, extend all four exclusions to `item.slot !== undefined` whose host is a run member,
  or simply to any `slot`. I6 must use the **pre-edit** cached host and guest poses: in `relevel`, apply it from
  `original`, not from `pinned`.
- Add store tests: a FLOOR guest at y > 0 survives `setRoom`, and a guest moves exactly once.

**M3. The corner rules at non-ok angles contradict themselves, and unlinked runs at a corner are unchecked.**
- §5.3 says that for `reflex` and `angle`, "no corner modules are allowed, and the runs end against each other as
  straight runs" (CV3-00 §5.1: "fillers and `CORNER_MISMATCH`").
- But `CORNER_MISMATCH` is G and fires on any `ok === false` (§6.2). Any new linked corner outside 85–95° is therefore
  a BLOCK, even a correct straight butt joint with a filler. The e2e test "corner at 80° → BLOCK" codifies this.
- The user's only way out is to leave `corners` unset. Then two same-kind runs on adjacent walls that both reach the
  vertex overlap in the corner square, and only the `ITEM_OVERLAP` **WARNING** (`validation.ts:700-740`) reports it.
- At a reflex vertex the runs diverge and cannot collide, so a BLOCK there is wrong as well.
- **Fix:**
  - (a) For `angle`, resolve as `type: 'NONE'` with `sweepClear`, which works at any angle (the closed forms are only
    an oracle inside ±5°). Emit `CORNER_COLLISION` (G) on overlap and `CORNER_GAP` (W) on gaps. Raise
    `CORNER_MISMATCH` only when a corner or blind module sits at that vertex, as an S `CORNER_MODULE_MISPLACED`-style
    issue.
  - (b) For `reflex`, report nothing beyond the per-item checks.
  - (c) For two same-kind room-wall runs that both reach a shared vertex without `corners`, either resolve an
    implicit NONE corner, which gives the same `CORNER_COLLISION`, or add an S `CORNER_UNLINKED`.
  - Update the e2e test to "80° with a corner module → BLOCK; 80° straight butt with clearance → saves".

**M4. `RUN_SPAN_OVERLAP` is labelled S ("a room edit cannot cause it") but depends on the room.**
- Take two runs of one kind on one wall, one with `fixedEnd` START and one with END. Shrinking the wall makes their
  spans overlap.
- As an S code it is a BLOCK unless the stored-scene baseline holds the same key. The current baseline
  (`customFurnitureBaselineOf(stored, templates)`, `customFurniture.ts:172`) takes no room, so it cannot hold that
  key, and autosave is refused after a room edit.
- **Fix:** classify it G (with the M1 key baseline). Add a rule to §6.1: an S code must be computable from the scene and
  catalogue alone. Every room-dependent code is G.

**M5. A non-finite derived pose can brick a design.**
- The server writes the normalised scene without parsing it again (`designs.service.ts:316-323`). A NaN or ±Infinity
  becomes JSON `null`.
- `Vec3Schema` is `.finite()` (`scene-schema/src/index.ts:39-42`), so every later `SceneDocumentSchema.parse`
  (`view`, `get`, share, copy, messaging: `designs.service.ts:676`, `sharing.service.ts:116,240`,
  `messaging.service.ts:364`) throws, and the design becomes unreadable (500).
- Possible sources:
  - the closed forms divide by `sin θ`;
  - a sliver wall whose `dir` is computed from a near-zero length;
  - a ceiling clamp fed bad data.
- **Fix:**
  - (a) In the engine, compute corner offsets only for `ok` corners, guard `sin θ` and wall length, and keep the cached
    pose plus `RUN_DETACHED {reason: 'degenerate'}` for any member whose derived pose is not finite.
  - (b) On the server, run `SceneDocumentSchema.parse` (or a finiteness assertion) on the normalised scene before the
    compare-and-set write, so the failure is a 400 and not a stored poison document.
  - (c) Add a property test: random rooms and offsets always give finite poses.

**M6. The 03a acceptance and the rollback floor are mis-stated.**
- 03a puts `applyRunPoses` and the run codes inside `validateScene`, which is the server's validator
  (`designs.service.ts:658-663`). It also changes the strict `KitchenRunSchema`. So "no API or web behaviour change
  beyond compile fixes" (§11) is not true.
- The existing API e2e suites build runs in the 01a shape. Grep finds `kitchenRuns`/`KitchenRun` in
  `apps/api/test/config-line-seed.e2e.ts`, `config-templates.e2e.ts` and `custom-furniture-guard.e2e.ts`. They break
  in 03a, not 03b.
- The rollback floor is the first **deployed** commit that carries the 03a schema. From that commit, stored runs have
  the new strict shape and an older API fails to parse them. It is not 03b.
- **Fix:** 03a acceptance also updates and runs those three API e2e suites and the designs-capabilities spec. §12
  names the 03a schema commit as the floor, recorded in the 01a §9a `merge-base` check. Alternatively, keep
  `validateScene` wiring out of 03a and land it in 03b; the first option is simpler.

### Minor

**m1. Drop the legacy reader.**
- `KitchenRunSchema` has never reached `main`: `git show origin/main:packages/scene-schema/src/index.ts` has no
  `KitchenRun`. So no deployed API has ever accepted a run, which is a stronger argument than "the flag is off".
- The `z.preprocess` (OpenAPI and zod 4 pipe typing), the mixed-shape 400 and the `RUN_ITEM_UNPLACED`-as-legacy path
  are cost without benefit.
- The proposed mapping also forces `fixedEnd: 'START'` and drops a stored `fixedEnd: 'END'`.
- **Fix:** replace the 01a fields outright and re-seed or reset local dev and e2e databases. Keep `RUN_ITEM_UNPLACED`
  only as an S BLOCK for crafted input.

**m2. A free corner end with `length` breaks when the wall grows.**
- I7 allows `length` at a free corner end when it ends within 1 mm of the vertex. Any wall growth then makes it
  `not-at-vertex`, so the corner is lost on unopened designs.
- **Fix:** an S rule: a free end that has a `corners` entry has no `length`. Simpler still: drop `length` and derive
  the span from the members (to the vertex at a corner end). Then `RUN_GAP` covers only internal gaps, which also
  removes noise warnings for runs that do not fill their wall.

**m3. A wall split silently moves END-fixed runs.**
- `splitWall` keeps the id on the start half (`wallIds.ts:152-170`). An END-fixed run, and its corner, therefore jump
  to the new mid vertex, and the partner is no longer adjacent.
- The property test "split a wall → poses equal a fresh derivation" passes trivially.
- **Fix:** an END-fixed run whose `corners.end` partner is no longer on the next wall becomes
  `RUN_DETACHED {reason: 'corner-moved'}` with cached poses kept. Assert concrete expected poses in the split test.

**m4. Face-swap detection is path-dependent.**
- The check compares against the members' cached `rotationY` (§5.1). One 120° rotation detaches the run, while two
  60° rotations with a save in between keep it attached.
- Acceptable, but document it in §5.1, and test both paths so the behaviour is intended.

**m5. Detached runs and unplaced members escape overlap checks.**
- They keep client-supplied poses, yet the "same run" `ITEM_OVERLAP` exemption (§6.3.3) still applies, and
  `RUN_MODULE_OVERLAP` is interval-based. So two detached members can overlap in the world with no issue at all.
- **Fix:** exempt only members with derived poses in resolved (attached) runs.

**m6. Missing template data changes derived poses.**
- When the template or line is missing (`templateCatalogFor` drops DRAFT lines, `designs.service.ts:611-616`; a line
  can also become unavailable), §5.2 falls back to straight modules and `CARCASS_DEFAULTS.wallUnitBottom`. The
  server would then normalise and write jumped WALL poses.
- **Fix:** a member whose `moduleType` or line is unknown keeps its cached pose. The WALL top is computed from the
  others, or the run is treated as detached.

**m7. Share poses depend on which members are published.**
- The WALL top uses the max member height (I5), and `filterSceneItems` first removes unpublished members
  (`sharing.service.ts:126-129`). Share poses can therefore differ from the editor.
- **Fix:** normalise in `publicShare` on the server (`applyRunPoses` with the room, before `filterSceneItems`). The
  SharePage then renders as-is and has no engine dependency on the room path.

**m8. `setRoom` is not undoable.**
- It maps `past`/`future` through `relevel` and is not itself an undo step (`editor.store.ts:2964-3003`). §8.2
  ("undoable with it") is wrong.
- **Fix:** put `applyRunPoses` inside `relevel`, so past and future scenes are also re-derived for the new room, and
  correct the wording.

**m9. The lock list is incomplete.**
- §8.3 omits `setItemHeight`, `setRotation`, keyboard nudge (it goes through `moveItem`), `addBundle`, and generic
  `commit` mutations (`editor.store.ts:335-374`).
- **Fix:** add these. Also run `applyRunPoses` as the last step of `commit()`, so a missed lock cannot desync the
  editor from server normalisation; the locks then only add a notice.

**m10. Deleting the last member leaves an empty run.**
- The empty run still counts as a placement (`customFurniture.ts:295-303`) and keeps its partner's `corners`.
- **Fix:** delete removes the empty run and the reciprocal corner entry (reuse `filterSceneItems`).

**m11. `BLIND_PULL_MIN` counts the fronts twice.**
- The envelope depth already includes `FRONT_T + FRONT_GAP` (`carcass/parts.ts:12`), so the joiner's front plane is at
  `d_j`. The physically needed clearance is `HANDLE_OVERHANG_MAX` (0.035) plus a gap; 0.055 over-pulls by 0.020 m.
- **Fix:** either define it as `HANDLE_OVERHANG_MAX` + an explicit margin, or keep 0.055 and document the 0.020 as a
  deliberate margin. In both cases correct the CV3-02 §4 wording ("fronts stand in front of that line").
- The closed forms themselves check out: 0.079, 0.655, 0.602 and 0.055 recomputed; BLIND at 95° gives 0.0048.

**m12. Corner test oracles.**
- The L `joinerReserve` closed form is given only at 90°, but §10 claims "closed forms equal the sweep" for L at 85°
  and 95°. Give the general form, or limit the oracle to 90° for L.
- `sweepClear` must define the never-clears case (`+∞` → collision).
- The property test "overlap at `t − 1e-4`" is flaky. When `|dir·axis|` is small, the penetration there stays inside
  SAT's 1e-4 tolerance (`geometry.ts:69-100`). Use `t − 2·tol/|dir·axis|`, or 1e-3.

**m13. A `runOffset` without a `runId` is undefined.**
- It triggers the capability, but `hasCustomFields` (`customFurniture.ts:316`) does not treat it as CV3 content for the
  flag rule.
- **Fix:** an S `RUN_OFFSET_ORPHAN`, or include `runOffset` in `hasCustomFields`.

**m14. Normalisation should own every run-derived field.**
- I1 says the anchor equals `CONFIG_MODULE_ANCHOR[moduleType]`, but no issue code enforces it.
- **Fix:** fold anchor mismatches into `RUN_KIND_MISMATCH`, and delete `wallIndex` on members of a BASE run.

**m15. Deploy wording and the `-v2` rule.**
- `infra/deploy.sh:37` starts api and web in one `compose up -d`, so "03c only after 03b deployed" requires two
  deploys. Restate it: 03b and 03c may ship together while the flag is off, and the real gate is "flag on only after
  the 03b API and 03c web are both live".
- Extend the `-v2` rule: any later field on a `.strict()` object (run, config) also moves the rollback floor, because an
  older API then fails to read it (500), not just strips it.

**m16. Free WALL items are never checked against WALL-run members.**
- Shelves or curtain rails can overlap WALL-run members unchecked: `ITEM_OVERLAP` covers FLOOR items only
  (`validation.ts:700`).
- **Fix:** add a WARNING for WALL-anchored non-members that intersect a WALL-run member's interval and band.

**m17. Slot guests stay free and unconstrained until 06.**
- Until `SLOT_MISFIT` (06), a valid slot guest is quota-free and can be placed anywhere.
- **Fix:** state in §12 that the flag must not go on before 06.

**m18. The plan document has drifted.**
- CV3-00 §4.2 and §5.1 still describe `start`/`end`, write-back reflow, "re-clamp" and id remap on copy.
- **Fix:** update the plan to ADR-03-1 (copies keep wall ids, verified in `rooms.wall-ids.spec.ts:299`).

## Answers to the review questions

1. **ADR-03-1.** The "no live data" argument is true, and stronger than stated: there is no run schema on `main`, the
   flag defaults to false (`env.schema.ts:20`, `.env.production.example:30`), and only test tools declare the key.
   - The model is sound for straight runs, L, re-anchor and rotation. A U back run with corners at both ends works,
     because one end is fixed and the other is free with `length` absent (m2).
   - Simpler: drop the legacy reader (m1), and possibly `length` (m2). Wall-split behaviour needs defining (m3).
2. **Reflow as re-derivation** is correct and safe with server recompute, autosave and old clients (409 or read-only).
   CV2-12b reprojection already skips members.
   - Gaps: slot guests (M2), the share page (m7), undo stacks (m8), and the poison-pose guard (M5).
   - Wall-id reconcile is fine, apart from END-fixed runs on a split (m3).
3. **Corner math, openings and classes.**
   - The corner math is correct (recomputed), apart from the blind margin (m11) and the oracles (m12).
   - Autosave can be blocked after a room edit (B1, M1, M4).
   - The non-ok corner rules are inconsistent (M3).
   - Crafted invalid input is caught (S BLOCKs, server normalisation), apart from m13 and m14.
4. **Exemptions.** `ITEM_OVERLAP` is only a WARNING today, so no BLOCK hole opens. The real gaps are unlinked corners
   (M3), detached members (m5) and WALL-anchored free items (m16). The `ROOM_BOUNDARY` softening is narrowly keyed to
   `RUN_OVERFLOW` members and opens nothing for non-run items, but it is too narrow (B1).
5. **Server.**
   - Order, codes, quota (D9), flag 422 and capability 409 are all unchanged.
   - The body limit (192 kB), `MAX_SCENE_ITEMS` 400, 8 runs and 60 members bound the work.
   - zod 4 numbers reject NaN and Infinity, and the bounds cap the magnitudes.
   - The single remaining risk is a derived non-finite pose (M5). There is no nesting depth in the new fields.
6. **Capability.** Redefining `custom-furniture-v1` is safe, because no shipped client ever declared it. Restate the
   timing and extend the `-v2` rule (m15).
7. **Web.**
   - The D10 fade path reuse is correct: `itemFadeAlpha`/`applyItemFade` (`shellFade.ts:22-29`), the per-frame read
     in `PlacedItemMesh.tsx:1184-1195`, and no new draws.
   - The perf budget is consistent with plan §8 (≤ 4 draws and 600 tris per module, 15k tris for the 25-module U;
     the 172 draws in the phone gate include the room).
   - The 1 % R3F tolerance is fine, as long as the seed keeps the same modules.
   - Locks are incomplete (m9).
8. **Split.** 03a → 03b → 03c is reviewable and independently testable once M6 corrects the 03a acceptance and the
   rollback floor.
